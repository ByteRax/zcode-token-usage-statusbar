# -*- coding: utf-8 -*-
"""scripts/hot3.py（全面热更新 3.0 组合协议）的行为测试：真实 Git 仓库＋真实 worktree＋临时运行目录，
经 deploy_hot.main 的协议入口跑完整事务；业务域监督核用替身（按盘上真实清单即时回执），真监督核的端到端
另见 DeployHotSupervisorE2E。不碰真实运行目录、不起取证进程。

契约见 specs/hot-update-3.md：冻结不回读同伴活树、组合是「基线＋有序任务向量」的纯函数、撤销只动自己、
外部字节受保护、幂等与过期修订、崩溃重入与租约接管。
"""
import contextlib
import errno
import hashlib
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module, node_env, real_node  # noqa: E402

deploy_hot = load_module("deploy_hot_under_test_hot3", ROOT / "scripts" / "deploy_hot.py")
hot3 = deploy_hot._hot3_module()

# 协议发布的组合阶段真跑 node --check（分片型产物的投影语法检查不走注入的 check），deploy_hot 缺省找 PATH 上的 node。
# PATH 上没有 node 的机器（Windows 开发机常常只有宿主自带的 ZCode.exe）要经 --node 指过去（每日巡检 2026-12-25，
# WDA-479：此前 35 条用例在这类机器上恒以 VERIFICATION_FAILED「node --check 没跑成」收场）。两处都没有 node 才跳过。
NODE = real_node()


def node_args():
    return ["--node", NODE] if NODE else []


def coordinator(run_dir, **kw):
    """进程内构造协调器：node 与 CLI 入口同一条解析。"""
    return hot3.Coordinator(deploy_hot, run_dir, node=NODE or "node", **kw)


def _can_symlink():
    """本机当前用户能否创建符号链接（Windows 非管理员且未开开发者模式时不能：WinError 1314）。
    不能时依赖符号链接的篡改用例跳过——产品侧对链接／重解析点的拒绝逻辑在 Windows 上另有 junction 之外的覆盖。"""
    global _CAN_SYMLINK
    if _CAN_SYMLINK is None:
        probe = tempfile.mkdtemp(prefix="hot3-symlink-probe-")
        try:
            os.symlink(os.path.join(probe, "target"), os.path.join(probe, "link"))
            _CAN_SYMLINK = True
        except (OSError, NotImplementedError, AttributeError):
            _CAN_SYMLINK = False
        finally:
            shutil.rmtree(probe, ignore_errors=True)
    return _CAN_SYMLINK


_CAN_SYMLINK = None
needs_symlink = unittest.skipUnless(_can_symlink(), "本机不能创建符号链接（Windows 未开开发者模式／非管理员）")

PART_A = b"// part 01 header\nvar A = 1;\nvar SHARED = 'base';\n"
PART_B = b"// part 02 top\nvar B = 1;\n\n// separator\nfunction keep() { return true; }\n\nvar TAIL = 0;\n"
PY_BASE = b"ALPHA = 1\n\n\ndef mid():\n    return 'base'\n\n\nOMEGA = 1\n"
TS_BASE = b"var TS = 1;\n"
DOMAIN_GIT = b'"use strict";\nmodule.exports = { id: "git", abi: 1, stateVersion: 1,\n  create() { return { activate() {}, health() { return { ok: true }; }, api: { cap: 60 } }; } };\n'
DOMAIN_SETTINGS = b'"use strict";\nmodule.exports = { id: "settings", abi: 1, stateVersion: 1,\n  create() { return { activate() {}, health() { return { ok: true }; }, api: {} }; } };\n'
BOOTSTRAP = ('const MAIN_DOMAINS = [\n  { id: "git", files: ["domain-git.cjs"], services: ["LOG"], deps: {} },\n'
             '  { id: "settings", files: ["domain-settings.cjs"], services: ["LOG"], deps: {} },\n];\n').encode("utf-8")


def _write(root, name, data):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def _forget_deploy_lock(run_dir):
    """清掉这个运行目录的两把部署锁文件（规范键、旧字面键）：路径带符号链接时它们是两个文件，只清一个会在系统临时目录里越留越多。"""
    Path(deploy_hot.deploy_lock_path(run_dir)).unlink(missing_ok=True)
    Path(deploy_hot._legacy_deploy_lock_path(run_dir)).unlink(missing_ok=True)


def _closed_port():
    """一个没人监听的本机端口（绑住再放开）。真子进程的渲染端探针连它立刻被拒，不去连真实宿主的调试端口。"""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def _ok_check(path, name, node="node"):
    return True, ""


class FakeSupervisor:
    """业务域监督核替身：按盘上真实清单即时「换代」并落证据（事务号、代次、摘要、同 PID）。
    可按用例让某个组拒绝候选（health=False）或迟迟不核对（stall=True）。"""

    def __init__(self, case, run_dir, pid=424200):
        self.run = run_dir
        self.pid = pid
        self.gen = {}
        self.outcome = {}
        self.stall = set()
        self.reject = set()
        self.published = []
        self.instance = "inst-fake-1"
        self.digest = {}
        self.receipts = False     # 用例打开后按真监督核的形状落 .main-gen/receipts/<事务>.json（带实例号）
        self.boots = 1
        for group, files in (("git", ("domain-git.cjs",)), ("settings", ("domain-settings.cjs",))):
            self.digest[group] = (self._digest(files), "boot-1", 1)

    def restart(self, active=None):
        """宿主换 session：新进程、新实例号，没有上一个 session 的任何事务记录；在用字节按盘上现状重新装配。
        active 可指定某组新 session 实际在用的摘要（默认等于盘上字节）。"""
        self.boots += 1
        self.instance = "inst-fake-%d" % self.boots
        self.pid += 1
        self.gen, self.outcome = {}, {}
        for group, files in (("git", ("domain-git.cjs",)), ("settings", ("domain-settings.cjs",))):
            self.digest[group] = ((active or {}).get(group, self._digest(files)), "boot-%d" % self.boots, 1)

    def write_receipt(self, tx_id, group, state, epoch):
        path = self.run / ".main-gen" / "receipts" / (tx_id + ".json")
        path.parent.mkdir(parents=True, exist_ok=True)
        digest = self.digest[group][0]
        path.write_text(json.dumps({"schema": 1, "group": group, "transactionId": tx_id, "state": state, "at": int(time.time() * 1000),
                                    "generation": self.gen.get(group, 0), "epoch": epoch, "digest": digest, "source": "dev",
                                    "runtimeInstanceId": self.instance, "identity": {"pid": self.pid, "startedAt": self.boots},
                                    "fence": (self.last_extra or {}).get("fence") if getattr(self, "last_extra", None) else None}),
                        encoding="utf-8")

    def _digest(self, files):
        digests = {n: hashlib.sha256((self.run / n).read_bytes()).hexdigest() for n in files}
        return hashlib.sha256("\n".join(n + "\0" + digests[n] for n in files).encode()).hexdigest()

    def publish(self, target_dir, group, files, *, transaction_id=None, epoch=None, source="deploy", extra=None):
        self.published.append((group, tuple(files), transaction_id, epoch))
        self.last_extra = extra
        if group in self.stall:
            self.outcome[group] = (transaction_id, "WAITING_FILES")
            return {"transactionId": transaction_id, "epoch": epoch}
        digest = self._digest(files)
        if group in self.reject:
            self.reject.discard(group)
            self.outcome[group] = (transaction_id, "REJECTED")
        else:
            self.gen[group] = self.gen.get(group, 0) + 1
            self.outcome[group] = (transaction_id, "ACTIVE")
            self.digest[group] = (digest, transaction_id, epoch)
        if self.receipts and transaction_id:
            self.write_receipt(transaction_id, group, self.outcome[group][1], epoch)
        return {"transactionId": transaction_id, "epoch": epoch}

    def evidence(self, run_dir=None):
        groups = {}
        for group in ("git", "settings"):
            tx, state = self.outcome.get(group, ("boot-1", "ACTIVE"))
            digest, active_tx, epoch = self.digest.get(group, ("", "boot-1", 0))
            row = {"state": "ACTIVE" if state != "REJECTED" else "ROLLED_BACK", "generation": self.gen.get(group, 1),
                   "transactionId": active_tx, "digest": digest, "epoch": epoch or 1, "source": "dev" if active_tx != "boot-1" else "boot",
                   "files": [{"name": n, "sha256": hashlib.sha256((self.run / n).read_bytes()).hexdigest()}
                             for n in (("domain-git.cjs",) if group == "git" else ("domain-settings.cjs",))],
                   "resources": None}
            if state in ("ACTIVE", "REJECTED") and tx != "boot-1":
                row["lastOutcome"] = {"state": state, "transactionId": tx, "reason": "健康检查未通过" if state == "REJECTED" else "",
                                      "oldResources": None}
            if state == "WAITING_FILES":
                row["pending"] = {"state": "WAITING_FILES", "transactionId": tx}
            groups[group] = row
        return {"schema": 1, "abi": 1, "runtimeInstanceId": self.instance,
                "identity": {"pid": self.pid, "startedAt": 1}, "state": "ACTIVE", "groups": groups}


@unittest.skipUnless(NODE, "需要 node（PATH 上没有时用 ZUSAGE_TEST_NODE 指过来）：组合阶段的语法检查真跑 node --check")
class Hot3Fixture(unittest.TestCase):
    TS = TS_BASE   # 基线里的 turn-stats.js（随机漫游用例换成多行文件，每个任务各占一行）
    CANONICAL = False   # True：临时目录按规范拼写用。缺省拿到的是带符号链接的 /var/…，部署锁的规范键与旧字面键
                        # 恰好是两个文件；真实运行目录没有符号链接，两把键是同一个文件

    def setUp(self):
        os.environ[hot3.FAULT_ENV] = "1"   # 故障钩子的总开关：只有测试进程（和它起的子进程、进程内的协调器）里钩子才生效
        self.addCleanup(os.environ.pop, hot3.FAULT_ENV, None)   # 用例结束就摘掉：不让同进程里别的测试也带着开关
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.base = Path(self._tmp.name)
        if self.CANONICAL:
            self.base = self.base.resolve()
        self.repo = self.base / "main-repo"
        self.run = self.base / "runtime"
        self.repo.mkdir()
        self.run.mkdir()
        self.addCleanup(_forget_deploy_lock, self.run)
        self._git(self.repo, "init", "-b", "main")
        self._git(self.repo, "config", "user.email", "test@example.com")
        self._git(self.repo, "config", "user.name", "Test")
        self._git(self.repo, "config", "core.autocrlf", "false")
        (self.repo / "scripts").mkdir()
        for name in ("build_overlay.py", "js_strip_comments.py", "deploy_hot.py", "hot3.py",
                     "verify_js_transform.py", "verify_js_transform.cjs"):
            shutil.copy2(ROOT / "scripts" / name, self.repo / "scripts" / name)
        (self.repo / "scripts" / "vendor" / "acorn").mkdir(parents=True)
        shutil.copy2(ROOT / "scripts" / "vendor" / "acorn" / "acorn.js", self.repo / "scripts" / "vendor" / "acorn" / "acorn.js")
        for name in ("runtime_lock.py", "sync_plugin.py"):   # deploy_hot 的根依赖
            shutil.copy2(ROOT / name, self.repo / name)
        _write(self.repo, "src/overlay/01-part-a.js", PART_A)
        _write(self.repo, "src/overlay/02-part-b.js", PART_B)
        overlay, _err = deploy_hot.assemble_bundle_from_tree(self.repo, "overlay.js")   # 提交的产物＝构建器去注释后的拼接
        self.assertIsNotNone(overlay)
        self.overlay = overlay
        _write(self.repo, "zusage.py", PY_BASE)
        _write(self.repo, "turn-stats.js", self.TS)
        _write(self.repo, "domain-git.cjs", DOMAIN_GIT)
        _write(self.repo, "domain-settings.cjs", DOMAIN_SETTINGS)
        self._git(self.repo, "add", ".")
        self._git(self.repo, "commit", "-q", "-m", "baseline")
        _write(self.repo, "overlay.js", overlay)
        self._git(self.repo, "add", ".")
        self._git(self.repo, "commit", "-q", "-m", "overlay product")
        for name, data in (("overlay.js", overlay), ("zusage.py", PY_BASE), ("turn-stats.js", self.TS),
                           ("domain-git.cjs", DOMAIN_GIT), ("domain-settings.cjs", DOMAIN_SETTINGS)):
            _write(self.run, name, data)
        _write(self.run, "inject-main.cjs", BOOTSTRAP)
        self.sup = FakeSupervisor(self, self.run)
        # 进程内缓存不跨用例：上一个用例验过的字节、查过的祖先关系留到这个用例，数子进程、数验证次数的断言会失真
        hot3._SYNTAX_CHECKED.clear()
        hot3._OBJECT_CACHE.clear()
        hot3._OBJECT_CACHE_BYTES = 0
        hot3._FORK_ORDER.clear()
        deploy_hot._verified_candidates.clear()
        deploy_hot._verified_ready.clear()
        patches = [mock.patch.object(deploy_hot, "_publish_domain_ready", self.sup.publish),
                   mock.patch.object(deploy_hot, "_read_gen_evidence", lambda run_dir: self.sup.evidence(run_dir)),
                   mock.patch.object(deploy_hot, "live_supervisor", lambda run_dir, alive=None: self.sup.evidence(run_dir))]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        self.layers = []

    def _git(self, cwd, *args):
        proc = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, encoding="utf-8",
                              errors="replace", timeout=30, creationflags=deploy_hot._NO_WINDOW)
        self.assertEqual(proc.returncode, 0, f"git {' '.join(args)} failed: {proc.stderr}")
        return proc.stdout.strip()

    def wt(self, name):
        path = self.base / name
        self._git(self.repo, "worktree", "add", "-d", str(path), "HEAD")
        return path

    def main(self, wt, argv, renderer=None, pids=None, check=_ok_check, alive=None):
        """在 wt 这个工具树里跑 deploy_hot.main（协议入口）。renderer／pids 是取证替身。"""
        out = io.StringIO()
        with mock.patch.object(deploy_hot, "ROOT", Path(wt)), contextlib.redirect_stdout(out), \
                contextlib.redirect_stderr(out):
            code = deploy_hot.main(["--wait", "0", *node_args(), *argv], run_dir=self.run, check=check,
                                   evidence=renderer or (lambda node, port: (False, "跳过渲染端取证")),
                                   pids=pids or (lambda: None), alive=alive)
        return code, out.getvalue()

    def cli(self, wt, *argv, fault=None, expect=None):
        """真子进程跑协议 CLI（真实锁、真实语法检查、真实取证；没有监督核）。fault 是故障钩子表。
        渲染端探针连一个没人监听的端口：不去读真实宿主正在用的窗口。"""
        hook = self.run / "hot3-fault-hook.json"
        hook.unlink(missing_ok=True)
        if fault:
            hook.write_text(json.dumps(fault), encoding="utf-8")
        try:
            proc = subprocess.run([sys.executable, "-B", str(Path(wt) / "scripts" / "deploy_hot.py"), "--runtime", str(self.run),
                                   "--wait", "0", *node_args(), "--port", str(_closed_port()), *argv], capture_output=True,
                                   encoding="utf-8", errors="replace", timeout=120,
                                  env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1"), creationflags=deploy_hot._NO_WINDOW)
        finally:
            hook.unlink(missing_ok=True)
        if expect is not None:
            self.assertEqual(proc.returncode, expect, proc.stdout + proc.stderr)
        return proc.returncode, proc.stdout + proc.stderr

    def status(self, wt):
        path = self.base / "status.json"
        path.unlink(missing_ok=True)
        code, out = self.main(wt, ["--status", "--report-json", str(path)])
        self.assertEqual(code, 0, out)
        return json.loads(path.read_text(encoding="utf-8"))

    def run_json(self, wt, argv, **kw):
        path = self.base / "report.json"
        path.unlink(missing_ok=True)
        code, out = self.main(wt, [*argv, "--report-json", str(path)], **kw)
        self.assertTrue(path.is_file(), out)
        return code, json.loads(path.read_text(encoding="utf-8")), out

    def adopt(self, wt, *extra):
        code, out = self.main(wt, ["--migrate", "--reason", "adopt", *extra])
        self.assertEqual(code, 0, out)
        return out

    def task_id(self, wt):
        git_dir = self._git(wt, "rev-parse", "--absolute-git-dir")
        return (Path(git_dir) / hot3.UUID_FILE).read_text(encoding="utf-8").strip()

    def store(self):
        return hot3.Store(self.run).load()


class Hot3AdoptTests(Hot3Fixture):
    def test_status_before_adoption_is_read_only_and_creates_nothing(self):
        code, out = self.main(self.repo, ["--status"])
        self.assertEqual(code, 0, out)
        self.assertIn("还没有 hot3 活动层", out)
        self.assertFalse((self.run / ".main-gen").exists(), "只读命令不创建运行目录状态")
        self.assertFalse((Path(self._git(self.repo, "rev-parse", "--absolute-git-dir")) / hot3.UUID_FILE).exists(),
                         "只读命令不注册任务")

    def test_migrate_builds_baseline_from_the_commit_and_seals_foreign_bytes(self):
        """R06／W10：运行目录里等于提交的字节按提交建基线（分片型带分片）；不等于的（遗留热修）整体封存为
        legacy，显式标「不可独立撤销」，不猜分。"""
        _write(self.run, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 99  # hand edit"))
        code, report, out = self.run_json(self.repo, ["--migrate", "--dry-run"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["recovery"]["sealed"], ["zusage.py"])
        self.assertFalse((self.run / ".main-gen" / "hot3").exists(), "干跑不落盘")
        self.adopt(self.repo)
        manifest = self.store()
        self.assertEqual(manifest["generation"], 0)
        self.assertEqual(manifest["baseline"]["sealed"], ["zusage.py"])
        self.assertEqual(manifest["baseline"]["files"]["overlay.js"]["kind"], "shards")
        self.assertTrue(manifest["baseline"]["files"]["zusage.py"]["legacy"])
        self.assertIn(b"OMEGA = 99", (self.run / "zusage.py").read_bytes(), "封存不改磁盘")
        code, out = self.main(self.repo, ["--migrate", "--reason", "again"])
        self.assertEqual(code, 1, out)
        self.assertIn("不能重复采纳", out)

    def test_sealed_legacy_file_accepts_new_deltas_by_three_way_and_is_not_independently_revertible(self):
        _write(self.run, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 99  # hand edit"))
        self.adopt(self.repo)
        _write(self.repo, "zusage.py", PY_BASE.replace(b"ALPHA = 1", b"ALPHA = 2"))
        code, report, out = self.run_json(self.repo, ["--reason", "r1", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)   # 只改 Python、宿主离线：已落盘待启动装配
        data = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 2", data)
        self.assertIn(b"OMEGA = 99", data, "封存的遗留字节被保留，新增量三方移植叠加")
        code, report, out = self.run_json(self.repo, ["--rollback", "main-repo", "--reason", "rb"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "NO_PREVIOUS", "首次发布的修订没有上一个：封存层不可独立撤销")

    def test_a_dry_run_writes_nothing(self):
        self.adopt(self.repo)
        _write(self.repo, "src/overlay/01-part-a.js", PART_A.replace(b"var A = 1;", b"var A = 42;"))
        code, report, out = self.run_json(self.repo, ["--reason", "dry", "--dry-run"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["recovery"]["willWrite"][0]["name"], "overlay.js")
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.overlay)
        self.assertEqual(self.store()["generation"], 0)
        self.assertFalse(list((self.run / ".main-gen" / "hot3" / "tx").glob("*.json")))


class Hot3ComposeTests(Hot3Fixture):
    def test_ten_worktrees_publish_independent_shards_and_the_composition_replays_identically(self):
        """W01：10 个真实 Git 树各加一个独立分片，逐个发布后全部贡献可见；只从冻结对象冷重组得到的摘要相同。"""
        self.adopt(self.repo)
        trees = [self.wt("wt-%02d" % k) for k in range(10)]
        for k, tree in enumerate(trees):
            _write(tree, "src/overlay/03-wt-%02d.js" % k, ("var WT%02d = %d;\n" % (k, k)).encode())
            code, report, out = self.run_json(tree, ["--reason", "w01", "--files", "overlay.js"], renderer=lambda n, p: (False, "x"))
            self.assertEqual(code, 3, out)
        text = (self.run / "overlay.js").read_bytes()
        for k in range(10):
            self.assertIn(("var WT%02d = %d;" % (k, k)).encode(), text)
        manifest = self.store()
        self.assertEqual(len(manifest["composition"]["tasks"]), 10)
        self.assertEqual(manifest["generation"], 10)
        # 冷重组：新协调器只读 CAS 里的冻结对象，不读任何工作树
        co = coordinator(self.run, tool_dir=self.repo)
        code, report = hot3.cli(deploy_hot, _ns(**{"hot3_action": "verify"}), self.run)
        self.assertEqual(report["outcome"], "PASS", report)
        store = hot3.Store(self.run)
        revs = {t: store.read_rev(t, r) for t, r in manifest["composition"]["tasks"].items()}
        outcome = hot3.compose(store, deploy_hot, manifest["baseline"], [(t, revs[t]) for t in hot3.topo_order(revs)],
                               tool_dir=self.repo, registry=co._registry(), runtime_dir=self.run)
        self.assertTrue(outcome["ok"])
        self.assertEqual(outcome["composition"]["contentDigest"], manifest["composition"]["contentDigest"])
        self.assertEqual(outcome["composition"]["vectorDigest"], manifest["composition"]["vectorDigest"])

    def test_b_never_picks_up_a_s_unpublished_or_broken_edit(self):
        """W02：A 发布 A1 之后 A 的活树改成语法错误（未发布），B 发布只组合 A1+B，不回读 A 的活树。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "src/overlay/01-part-a.js", PART_A.replace(b"var A = 1;", b"var A = 111;"))
        code, report, out = self.run_json(a, ["--reason", "a1", "--files", "overlay.js"])
        self.assertEqual(code, 3, out)
        self.assertIn(b"var A = 111;", (self.run / "overlay.js").read_bytes())
        _write(a, "src/overlay/01-part-a.js", b"var A = ((( broken\n")
        _write(b, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 222;"))
        code, report, out = self.run_json(b, ["--reason", "b1", "--files", "overlay.js"])
        self.assertEqual(code, 3, out)
        text = (self.run / "overlay.js").read_bytes()
        self.assertIn(b"var A = 111;", text, "组合里仍是 A 发布过的 A1")
        self.assertIn(b"var B = 222;", text)
        self.assertNotIn(b"broken", text, "A 未发布的活树改动没有被带入")
        self.assertEqual((a / "src" / "overlay" / "01-part-a.js").read_bytes(), b"var A = ((( broken\n", "没改任何工作树")
        self.assertEqual((b / "src" / "overlay" / "02-part-b.js").read_bytes(), PART_B.replace(b"var B = 1;", b"var B = 222;"))

    def test_snapshot_that_changes_during_freeze_is_refused(self):
        """W03：冻结期间新增／删除／同 mtime 改写分片——两次枚举摘要不一致就有界重试后拒绝，无混合输入。"""
        self.adopt(self.repo)
        tree = self.wt("wt-a")
        _write(tree, "src/overlay/01-part-a.js", PART_A.replace(b"var A = 1;", b"var A = 7;"))
        calls = {"n": 0}
        real_read = hot3.read_units

        def mutating_read(host, work_dir, names):
            if calls["n"]:   # 第二次枚举之前改盘：同 mtime 改写、再加一个新分片，摘要必变
                _write(tree, "src/overlay/01-part-a.js", PART_A.replace(b"var A = 1;", b"var A = %d;" % (7 + calls["n"])))
                st = os.stat(tree / "src/overlay/01-part-a.js")
                os.utime(tree / "src/overlay/01-part-a.js", (st.st_atime, 1000000))
                _write(tree, "src/overlay/09-extra.js", b"var EXTRA = 1;\n")
            calls["n"] += 1
            return real_read(host, work_dir, names)
        with mock.patch.object(hot3, "read_units", mutating_read), mock.patch.object(hot3, "SNAPSHOT_TRIES", 2):
            code, report, out = self.run_json(tree, ["--reason", "w03", "--files", "overlay.js"], check=None)
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "SNAPSHOT_UNSTABLE")
        self.assertEqual((self.run / "overlay.js").read_bytes(), deploy_hot.assemble_bundle_from_tree(self.repo, "overlay.js")[0], "拒绝时运行文件未动")
        self.assertEqual(self.store()["generation"], 0)
        (tree / "src/overlay/09-extra.js").unlink()   # 稳定下来的同一棵树随后可以发布
        code, report, out = self.run_json(tree, ["--reason", "w03b", "--files", "overlay.js"], check=None)
        self.assertEqual(code, 3, out)

    def test_same_line_conflict_rejects_only_the_conflicting_task(self):
        """W04：两树改同一行 → 后来者被拒、旧层保留；第三树无交集照常提交。"""
        self.adopt(self.repo)
        a, b, c = self.wt("wt-a"), self.wt("wt-b"), self.wt("wt-c")
        _write(a, "zusage.py", PY_BASE.replace(b"return 'base'", b"return 'from-a'"))
        _write(b, "zusage.py", PY_BASE.replace(b"return 'base'", b"return 'from-b'"))
        _write(c, "turn-stats.js", b"var TS = 3;\n")
        code, report, out = self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        code, report, out = self.run_json(b, ["--reason", "b", "--files", "zusage.py"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "CONFLICT")
        self.assertEqual(report["detail"]["conflicts"][0]["kind"], "MODIFY_vs_MODIFY")
        self.assertEqual(report["detail"]["conflicts"][0]["file"], "zusage.py")
        self.assertIn(b"from-a", (self.run / "zusage.py").read_bytes(), "旧层保留")
        code, report, out = self.run_json(c, ["--reason", "c", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 3;\n")
        manifest = self.store()
        self.assertEqual(sorted(manifest["composition"]["tasks"]), sorted([self.task_id(a), self.task_id(c)]))
        self.assertNotIn(self.task_id(b), manifest["composition"]["tasks"])

    def test_reverse_order_of_disjoint_shards_gives_the_identical_product(self):
        """W05：同一文件的不同分片、两树反序发布 → 产物逐字节相同、可信原文验证通过。"""
        products = {}
        for order in (("wt-a", "wt-b"), ("wt-b", "wt-a")):
            self.setUp()
            self.adopt(self.repo)
            trees = {name: self.wt(name) for name in ("wt-a", "wt-b")}
            _write(trees["wt-a"], "src/overlay/01-part-a.js", PART_A.replace(b"var A = 1;", b"var A = 10;"))
            _write(trees["wt-b"], "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 20;"))
            for name in order:
                code, report, out = self.run_json(trees[name], ["--reason", name, "--files", "overlay.js"])
                self.assertEqual(code, 3, out)
            products[order] = (self.run / "overlay.js").read_bytes()
            manifest = self.store()
            products[order] = (products[order], manifest["composition"]["contentDigest"])
        self.assertEqual(products[("wt-a", "wt-b")], products[("wt-b", "wt-a")])
        self.assertEqual(self.store()["composition"]["files"]["overlay.js"]["members"],
                         sorted(self.store()["composition"]["files"]["overlay.js"]["members"]))


class Hot3ComposeEdgeTests(Hot3Fixture):
    def test_delete_vs_modify_rename_case_alias_and_binary_conflicts_report_both_sides(self):
        """W06：删除对修改（两种顺序）、重命名撞修改、大小写别名、二进制冲突都报告双方与冲突单元，不静默覆盖。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        (a / "src/overlay/02-part-b.js").unlink()                       # A 删除分片
        _write(b, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 5;"))   # B 修改同一分片
        code, report, out = self.run_json(b, ["--reason", "b", "--files", "overlay.js"])
        self.assertEqual(code, 3, out)
        code, report, out = self.run_json(a, ["--reason", "a", "--files", "overlay.js"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "CONFLICT")
        row = report["detail"]["conflicts"][0]
        self.assertIn(row["kind"], ("DELETE_vs_MODIFY", "MODIFY_vs_DELETE"), "删除撞修改：按规范顺序报哪一侧都行")
        self.assertEqual((row["file"], row["unit"]), ("overlay.js", "02-part-b.js"))
        self.assertTrue(row["ours"] and row["theirs"], "双方摘要都要报出来")
        self.assertEqual({row["task"], *row["members"]}, {self.task_id(a), self.task_id(b)}, "冲突双方都点名")
        self.assertIn(b"var B = 5;", (self.run / "overlay.js").read_bytes(), "B 的修改没有被 A 的删除静默覆盖")
        # 反序：先删后改 → 修改方被拒
        self.setUp()
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        (a / "src/overlay/02-part-b.js").unlink()
        _write(b, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 5;"))
        self.run_json(a, ["--reason", "a", "--files", "overlay.js"])
        code, report, out = self.run_json(b, ["--reason", "b", "--files", "overlay.js"])
        self.assertEqual(code, 1, out)
        self.assertIn(report["detail"]["conflicts"][0]["kind"], ("MODIFY_vs_DELETE", "DELETE_vs_MODIFY"))
        self.assertEqual(report["detail"]["conflicts"][0]["unit"], "02-part-b.js", "重命名（删＋增）撞上修改：报出冲突单元")
        # 大小写别名：磁盘大小写不敏感的文件系统上两个只差大小写的分片落不到同一个目录，只能来自伪造的修订——
        # 组合层必须拒绝（大小写敏感的 Linux 上则会在冻结时就被拦下）
        self.assertEqual(hot3._case_alias({"01-part-a.js", "01-PART-A.js"}), ("01-PART-A.js", "01-part-a.js"))
        c = self.wt("wt-c")
        _write(c, "src/overlay/03-c.js", b"var C = 1;\n")
        self.run_json(c, ["--reason", "c0", "--files", "overlay.js"])
        store = hot3.Store(self.run)
        manifest = store.load()
        rev = store.read_rev(self.task_id(c), manifest["tasks"][self.task_id(c)]["rev"])
        forged = json.loads(json.dumps(rev))
        alias_sha = store.put(b"var ALIAS = 1;\n")
        forged["delta"]["overlay.js"]["shards"]["01-PART-A.js"] = {"op": "add", "base": None, "new": alias_sha}
        forged["rev"] = "r" + hot3.content_digest({k: v for k, v in forged.items() if k not in ("rev", "frozenAt")})[:16]
        store.write_json(store.rev_path(self.task_id(c), forged["rev"]), forged)
        change = {self.task_id(c): {"rev": forged["rev"], "previous": None, "candidate": forged["rev"], "state": "active"}}
        meta = {"kind": "deploy", "taskId": self.task_id(c), "rev": forged["rev"], "frozenAt": forged["frozenAt"], "reason": "forged"}
        co = coordinator(self.run, tool_dir=self.repo, wait=0, evidence=lambda n, p: (False, "x"), pids=lambda: None)
        with self.assertRaises(hot3.Hot3Error) as caught:
            co._transact(store, manifest, change, meta)
        self.assertEqual(caught.exception.code, "CONFLICT")
        self.assertEqual(caught.exception.detail["conflicts"][0]["kind"], "CASE_ALIAS")
        self.assertNotIn(b"ALIAS", (self.run / "overlay.js").read_bytes())
        # 二进制：d 把 domain-settings.cjs 换成含 NUL 字节的合法 JS，e 再改 → 不做文本合并
        d, e = self.wt("wt-d"), self.wt("wt-e")
        _write(d, "domain-settings.cjs", DOMAIN_SETTINGS.replace(b'"use strict";', b'"use strict"; var BIN = "\x00";'))
        code, report, out = self.run_json(d, ["--reason", "d", "--files", "domain-settings.cjs"], check=_ok_check)
        self.assertEqual(code, 0, out)   # 含 NUL 的合法 JS 自己能发布（二进制不是语法错）
        _write(e, "domain-settings.cjs", DOMAIN_SETTINGS.replace(b"api: {}", b"api: { x: 1 }"))
        code, report, out = self.run_json(e, ["--reason", "e", "--files", "domain-settings.cjs"], check=_ok_check)
        self.assertEqual(code, 1, out)
        row = report["detail"]["conflicts"][0]
        self.assertEqual(row["kind"], "MODIFY_vs_MODIFY")
        self.assertIn("二进制", row["detail"])

    def test_same_bytes_from_two_tasks_dedup_with_dual_membership_and_survive_one_suspension(self):
        """W07：两树贡献同字节 → 第二个等效不重写；停用其中一树内容仍在、成员变化、无伪热更新。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        for tree in (a, b):
            _write(tree, "turn-stats.js", b"var TS = 9;\n")
        code, report, out = self.run_json(a, ["--reason", "a", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        before = (self.run / "turn-stats.js").stat().st_mtime_ns
        code, report, out = self.run_json(b, ["--reason", "b", "--files", "turn-stats.js"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["outcome"], "EQUIVALENT")
        self.assertTrue(report["tx"]["equivalent"])
        self.assertEqual(report["tx"]["writes"], [], "同字节不重写")
        self.assertEqual((self.run / "turn-stats.js").stat().st_mtime_ns, before, "无伪热更新")
        members = self.store()["composition"]["files"]["turn-stats.js"]["members"]
        self.assertEqual(sorted(members), sorted([self.task_id(a), self.task_id(b)]))
        code, report, out = self.run_json(b, ["--suspend", "wt-a", "--reason", "s"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["outcome"], "EQUIVALENT")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 9;\n", "内容仍在")
        self.assertEqual(self.store()["composition"]["files"]["turn-stats.js"]["members"], [self.task_id(b)])
        self.assertEqual(self.store()["generation"], 1, "停用一个同字节任务不进代")

    def test_reverting_to_the_fork_point_retires_the_contribution_and_restores_the_digest(self):
        """W08：A 发布 v1、v2 后把工作树还原 → 组合回到基线摘要；空计划不建代、不写、不留备份。"""
        self.adopt(self.repo)
        gen0 = self.store()["composition"]["contentDigest"]
        code, report, out = self.run_json(self.repo, ["--reason", "empty", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["outcome"], "NO_CHANGE")
        self.assertEqual(self.store()["generation"], 0)
        self.assertEqual(list(self.run.glob(".pre-*")), [])
        _write(self.repo, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 11"))
        self.run_json(self.repo, ["--reason", "v1", "--files", "zusage.py"])
        _write(self.repo, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 12"))
        self.run_json(self.repo, ["--reason", "v2", "--files", "zusage.py"])
        self.assertEqual(self.store()["generation"], 2)
        _write(self.repo, "zusage.py", PY_BASE)
        code, report, out = self.run_json(self.repo, ["--reason", "revert", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertEqual(self.store()["generation"], 3)
        self.assertEqual(self.store()["composition"]["contentDigest"], gen0, "A→B→A 摘要复原")
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE)
        self.assertEqual(self.store()["composition"]["tasks"], {})

    def test_a_stale_plan_is_recomputed_after_a_concurrent_commit(self):
        """W08（CAS）：规划之后、锁之前别的任务提交了新一代 → 锁内发现代次变了，解锁重算，两边贡献都在。"""
        self.adopt(self.repo)
        a, c = self.wt("wt-a"), self.wt("wt-c")
        _write(a, "src/overlay/01-part-a.js", PART_A.replace(b"var A = 1;", b"var A = 77;"))
        _write(c, "turn-stats.js", b"var TS = 44;\n")
        real_compose = hot3.compose
        fired = {"n": 0}

        def compose_then_peer_commits(*args, **kw):
            outcome = real_compose(*args, **kw)
            if fired["n"] == 0:   # A 的组合刚算完、还没进锁：C 这时提交了
                fired["n"] += 1
                self.run_json(c, ["--reason", "c", "--files", "turn-stats.js"])
            return outcome
        with mock.patch.object(hot3, "compose", compose_then_peer_commits):
            code, report, out = self.run_json(a, ["--reason", "a", "--files", "overlay.js"])
        self.assertEqual(code, 3, out)
        self.assertEqual(fired["n"], 1)
        self.assertEqual(self.store()["generation"], 2)
        self.assertIn(b"var TS = 44;", (self.run / "turn-stats.js").read_bytes(), "C 的提交没有被旧清单覆盖")
        self.assertIn(b"var A = 77;", (self.run / "overlay.js").read_bytes(), "A 重算后照常落地")

    def test_request_id_is_idempotent_and_a_late_candidate_never_regresses(self):
        """W09：同任务 v2、v3，v2 晚到不倒退；重复 requestId 返回同一结果、不重复写入。"""
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        tree = self.wt("wt-a")
        task_id = None
        _write(tree, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 2"))
        co = coordinator(self.run, tool_dir=tree, evidence=lambda n, p: (False, "x"), pids=lambda: None,
                              alive=lambda pid: True, wait=0)
        ident = hot3.task_identity(tree, create=True)
        task_id = ident["taskId"]
        rev2 = hot3.freeze_revision(store, deploy_hot, tree, task_id, ["zusage.py"], tool_dir=tree)
        time.sleep(0.002)
        _write(tree, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 3"))
        rev3 = hot3.freeze_revision(store, deploy_hot, tree, task_id, ["zusage.py"], tool_dir=tree)
        manifest = store.load()
        change = {task_id: {"rev": rev3["rev"], "previous": None, "candidate": rev3["rev"], "state": "active",
                            "identity": co._identity_fields(ident)}}
        meta = {"kind": "deploy", "taskId": task_id, "rev": rev3["rev"], "frozenAt": rev3["frozenAt"], "reason": "v3"}
        co._transact(store, manifest, change, meta)
        self.assertIn(b"OMEGA = 3", (self.run / "zusage.py").read_bytes())
        # v2 晚到：冻结得更早的候选不能再把活动修订拉回去
        manifest = store.load()
        change = {task_id: {"rev": rev2["rev"], "previous": rev3["rev"], "candidate": rev3["rev"], "state": "active"}}
        meta = {"kind": "deploy", "taskId": task_id, "rev": rev2["rev"], "frozenAt": rev2["frozenAt"], "reason": "v2-late"}
        with self.assertRaises(hot3.Hot3Error) as caught:
            co._transact(store, manifest, change, meta)
        self.assertEqual(caught.exception.code, "SUPERSEDED")
        self.assertIn(b"OMEGA = 3", (self.run / "zusage.py").read_bytes(), "v3 不倒退")
        self.assertEqual(self.store()["composition"]["tasks"][task_id], rev3["rev"])
        # 幂等：同一 requestId 再提交返回上一次的结果，代次不动
        _write(tree, "turn-stats.js", b"var TS = 31;\n")
        code, report, out = self.run_json(tree, ["--reason", "idem", "--request-id", "req-1", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        gen = self.store()["generation"]
        _write(tree, "turn-stats.js", b"var TS = 32;\n")
        code, report, out = self.run_json(tree, ["--reason", "idem", "--request-id", "req-1", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        self.assertTrue(report["replayed"])
        self.assertEqual(self.store()["generation"], gen, "重复 requestId 不重复写入")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 31;\n")

    def test_external_bytes_are_protected_until_explicitly_accepted(self):
        """W10：外部热修／旧工具写进来的字节受保护——任何写入都被阻断并列出 drift；显式 --accept-drift 才三方移植。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "zusage.py", PY_BASE.replace(b"ALPHA = 1", b"ALPHA = 21"))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        _write(self.run, "zusage.py", (self.run / "zusage.py").read_bytes().replace(b"return 'base'", b"return 'hand edit'"))
        _write(b, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 8"))
        code, report, out = self.run_json(b, ["--reason", "b", "--files", "zusage.py"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "EXTERNAL_WRITE")
        self.assertEqual(report["detail"]["drift"][0]["name"], "zusage.py")
        self.assertIn(b"'hand edit'", (self.run / "zusage.py").read_bytes(), "未知字节原样保留")
        self.assertNotIn(b"OMEGA = 8", (self.run / "zusage.py").read_bytes())
        status = self.status(b)
        self.assertEqual([d["name"] for d in status["recovery"]["drift"]], ["zusage.py"])
        code, report, out = self.run_json(b, ["--reason", "b", "--files", "zusage.py", "--accept-drift", "zusage.py"])
        self.assertEqual(code, 3, out)
        data = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"OMEGA = 8", data)
        self.assertIn(b"ALPHA = 21", data, "A 的贡献保留")
        self.assertIn(b"'hand edit'", data, "被接受的外部字节按三方移植保留")
        self.assertEqual(self.status(b)["recovery"]["drift"], [])

    def test_identity_survives_move_and_rejects_copies_and_never_takes_over_a_rebuilt_tree(self):
        """W11：复制 UUID 被拒；移动工作树照常；删除工作树后快照仍可重放；同名重建是另一个任务，不被误接管。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 31"))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        task_a = self.task_id(a)
        # 复制 UUID：b 的私有 gitdir 里放进 a 的 UUID 文件
        uuid_b = Path(self._git(b, "rev-parse", "--absolute-git-dir")) / hot3.UUID_FILE
        uuid_b.write_text(task_a + "\n")
        _write(b, "turn-stats.js", b"var TS = 2;\n")
        code, report, out = self.run_json(b, ["--reason", "copy", "--files", "turn-stats.js"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "DUPLICATE_UUID")
        uuid_b.unlink()
        _write(b, "zusage.py", PY_BASE.replace(b"ALPHA = 1", b"ALPHA = 7"))
        self.run_json(b, ["--reason", "b", "--files", "zusage.py"])
        task_b = self.task_id(b)
        self.assertNotEqual(task_a, task_b)
        # 移动 a：UUID 随私有 gitdir 走，任务不变
        moved = self.base / "wt-a-moved"
        self._git(self.repo, "worktree", "move", str(a), str(moved))
        _write(moved, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 32"))
        code, report, out = self.run_json(moved, ["--reason", "moved", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertEqual(report["task"]["taskId"], task_a)
        # 删除 b：贡献留在组合里，快照仍可重放；同名重建是新任务
        self._git(self.repo, "worktree", "remove", "--force", str(b))
        status = self.status(moved)
        self.assertIn(task_b, [t["taskId"] for t in status["recovery"]["tasks"]])
        code, report, out = self.run_json(moved, ["--verify"])
        self.assertEqual(report["outcome"], "PASS", report)
        b2 = self.wt("wt-b")
        self.assertNotEqual(self.task_id_of(b2), task_b)
        code, report, out = self.run_json(b2, ["--status"])
        self.assertEqual(len([t for t in report["recovery"]["tasks"] if t["label"] == "wt-b"]), 1, "新树还没登记，不接管旧任务")

    def task_id_of(self, wt):
        self._git(wt, "rev-parse", "--absolute-git-dir")
        return hot3.task_identity(wt, create=True)["taskId"]

    def test_forged_or_corrupt_objects_are_rejected_and_peer_builders_never_run(self):
        """W12：对象损坏、修订指向缺失分片 → 拒绝且不写；对端工作树的构建脚本永不执行。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "src/overlay/01-part-a.js", PART_A.replace(b"var A = 1;", b"var A = 5;"))
        _write(b, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 6;"))
        self.run_json(a, ["--reason", "a", "--files", "overlay.js"])   # a 自己发布：跑的是自己树里的构建器
        # a 发布之后它的构建器被换成了有毒的：b 再发布时绝不能执行对端的构建脚本
        poison = (a / "scripts" / "build_overlay.py")
        poison.write_bytes(b"import pathlib; pathlib.Path(__file__).with_name('POISONED').write_text('x')\n" + poison.read_bytes())
        with mock.patch.object(deploy_hot, "_BUILDER_CACHE", {}):
            code, report, out = self.run_json(b, ["--reason", "b", "--files", "overlay.js"])
        self.assertEqual(code, 3, out)
        self.assertFalse((a / "scripts" / "POISONED").exists(), "对端的构建脚本没有被执行")
        self.assertIn(b"var A = 5;", (self.run / "overlay.js").read_bytes(), "A 发布时冻结的分片照常参与组合")
        manifest = self.store()
        obj = hot3.Store(self.run).object_path(manifest["composition"]["files"]["overlay.js"]["sha"])
        os.chmod(obj, 0o644)
        data = bytearray(obj.read_bytes())
        data[-1] ^= 0x01
        obj.write_bytes(bytes(data))
        _write(b, "turn-stats.js", b"var TS = 3;\n")
        code, report, out = self.run_json(b, ["--reason", "corrupt", "--files", "turn-stats.js"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "CORRUPT")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), TS_BASE, "损坏输入下没有写入")
        code, report, out = self.run_json(b, ["--verify"])
        self.assertEqual(report["outcome"], "CORRUPT")


class Hot3RollbackTests(Hot3Fixture):
    def _abc(self):
        self.adopt(self.repo)
        self.a, self.b, self.c = self.wt("wt-a"), self.wt("wt-b"), self.wt("wt-c")
        _write(self.a, "zusage.py", PY_BASE.replace(b"ALPHA = 1", b"ALPHA = 10"))
        self.run_json(self.a, ["--reason", "a1", "--files", "zusage.py"])
        _write(self.b, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 100"))
        self.run_json(self.b, ["--reason", "b2", "--files", "zusage.py"])
        _write(self.c, "turn-stats.js", b"var TS = 5;\n")
        self.run_json(self.c, ["--reason", "c2", "--files", "turn-stats.js"])
        _write(self.a, "zusage.py", PY_BASE.replace(b"ALPHA = 1", b"ALPHA = 20"))
        self.run_json(self.a, ["--reason", "a2", "--files", "zusage.py"])
        _write(self.b, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 300"))
        self.run_json(self.b, ["--reason", "b3", "--files", "zusage.py"])

    def test_rollback_changes_only_its_own_task_and_survives_a_restart(self):
        """R01：A1 B2 C2 → A2 → B3 → 回滚 A ⇒ 只变成 A1 B3 C2；重启（重新读盘）后保持。"""
        self._abc()
        data = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 20", data)
        self.assertIn(b"OMEGA = 300", data)
        a2 = self.store()["tasks"][self.task_id(self.a)]["rev"]
        code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb-a"])
        self.assertEqual(code, 3, out)
        self.assertEqual(report["outcome"], "STAGED_OFFLINE")
        data = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 10", data)
        self.assertNotIn(b"ALPHA = 20", data)
        self.assertIn(b"OMEGA = 300", data, "B3 保留")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 5;\n", "C2 保留")
        fresh = json.loads((self.run / ".main-gen" / "hot3" / "store.json").read_text(encoding="utf-8"))
        revs = {t: fresh["tasks"][t]["rev"] for t in fresh["tasks"]}
        self.assertEqual(fresh["composition"]["tasks"][self.task_id(self.a)], revs[self.task_id(self.a)])
        self.assertEqual(fresh["composition"]["tasks"][self.task_id(self.b)], revs[self.task_id(self.b)])
        self.assertEqual(fresh["generation"], 6)
        # 再撤销一次：A1 已是它生效过的最早一版——没有更老的，如实 NO_PREVIOUS、无写入（不是又回到 A2：
        # 撤销两次不能等于没撤销）。要去 A2 得点名 --to，来去都只动 A
        code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb-a2"])
        self.assertEqual((code, report["outcome"]), (1, "NO_PREVIOUS"), out)
        self.assertIn(b"ALPHA = 10", (self.run / "zusage.py").read_bytes())
        self.assertEqual(self.store()["generation"], 6, "无写入")
        code, report, out = self.run_json(self.a, ["--rollback", "--to", a2, "--reason", "to-a2"])
        self.assertEqual(code, 3, out)
        self.assertIn(b"ALPHA = 20", (self.run / "zusage.py").read_bytes())
        self.assertIn(b"OMEGA = 300", (self.run / "zusage.py").read_bytes())
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 5;\n", "C2 保留")
        # 回到 A2 之后再撤销：去的是 A1（更老的最近一个），不是在两版之间来回切
        code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb-a3"])
        self.assertIn(b"ALPHA = 10", (self.run / "zusage.py").read_bytes())

    def test_rollback_is_blocked_by_a_dependent_and_only_a_joint_transaction_moves_both(self):
        """R02：B3 依赖 A2，撤销 A2 → 返回最小阻断链、B3 不降级；--with-dependents 才一起回退。"""
        self._abc()
        a_label = "wt-a"
        _write(self.b, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 400"))
        code, report, out = self.run_json(self.b, ["--reason", "b4", "--depends", a_label, "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        manifest = self.store()
        b_rev = manifest["tasks"][self.task_id(self.b)]["rev"]
        code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "BLOCKED_DEPENDENCY")
        chain = report["detail"]["chain"]
        self.assertEqual([c["task"] for c in chain], [self.task_id(self.b)])
        self.assertEqual(chain[0]["needs"], self.task_id(self.a))
        self.assertIn(b"ALPHA = 20", (self.run / "zusage.py").read_bytes(), "A2 没动")
        self.assertEqual(self.store()["tasks"][self.task_id(self.b)]["rev"], b_rev, "B 不降级")
        code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb", "--with-dependents"])
        self.assertEqual(code, 3, out)
        self.assertEqual(sorted(report["recovery"]["joint"]), sorted([self.task_id(self.a), self.task_id(self.b)]))
        data = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 10", data)
        self.assertIn(b"OMEGA = 300", data, "B 退回它的上一个修订 B3")

    def test_rollback_with_a_stale_expected_revision_writes_nothing(self):
        """R03：本任务修订已过期（--expect-revision 对不上）→ STALE、无写入、无旧清单覆盖。"""
        self._abc()
        gen = self.store()["generation"]
        code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb", "--expect-revision", "r0000000000000000"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "STALE")
        self.assertEqual(self.store()["generation"], gen)
        self.assertIn(b"ALPHA = 20", (self.run / "zusage.py").read_bytes())
        code, report, out = self.run_json(self.a, ["--reason", "x", "--files", "zusage.py", "--expect-revision", "r0000000000000000"])
        self.assertEqual(report["outcome"], "STALE")
        self.assertEqual(self.store()["generation"], gen)

    def test_suspend_resume_never_resurrects_what_a_later_revision_deleted(self):
        """R04：A2 删掉了 A1 的功能；暂停、恢复都不复活它，明确回滚才恢复。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "turn-stats.js", b"var TS = 1;\nvar FEATURE = 1;\n")
        self.run_json(a, ["--reason", "a1", "--files", "turn-stats.js"])
        self.assertIn(b"FEATURE", (self.run / "turn-stats.js").read_bytes())
        _write(a, "turn-stats.js", b"var TS = 2;\n")   # A2 去掉了 A1 的功能
        code, report, out = self.run_json(a, ["--reason", "a2", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        self.assertNotIn(b"FEATURE", (self.run / "turn-stats.js").read_bytes())
        code, report, out = self.run_json(a, ["--suspend", "--reason", "s"])
        self.assertEqual(code, 3, out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), TS_BASE)
        code, report, out = self.run_json(a, ["--resume", "--reason", "r"])
        self.assertEqual(code, 3, out)
        self.assertNotIn(b"FEATURE", (self.run / "turn-stats.js").read_bytes(), "恢复的是被停用的那个修订，不复活更早的内容")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 2;\n")
        code, report, out = self.run_json(a, ["--rollback", "--reason", "rb"])   # 明确回滚才恢复
        self.assertEqual(code, 3, out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 1;\nvar FEATURE = 1;\n")


class Hot3CrashTests(Hot3Fixture):
    """T02／T03／T05：每个协议步骤前后杀掉测试进程（真子进程、真锁），重入两次都落在完整的旧代或新代。"""

    def setUp(self):
        super().setUp()
        self.adopt(self.repo)
        self.a, self.b = self.wt("wt-a"), self.wt("wt-b")
        # 子进程里没有替身：放一份「监督核在运行」的证据（PID 是本测试进程），让发布就绪清单的那一步真的走到
        _write(self.run, ".main-gen/evidence.json", json.dumps({
            "schema": 1, "abi": 1, "runtimeInstanceId": "inst-sub", "identity": {"pid": os.getpid(), "startedAt": 1},
            "state": "ACTIVE", "groups": {g: {"state": "ACTIVE", "generation": 1, "files": [{"name": "domain-%s.cjs" % g, "sha256": ""}]}
                                          for g in ("git",)}}).encode("utf-8"))

    def _fresh_change(self, tag):
        _write(self.a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", ("OMEGA = %d" % tag).encode()))
        _write(self.a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", ("cap: %d" % tag).encode()))
        _write(self.b, "turn-stats.js", ("var TS = %d;\n" % tag).encode())

    def _consistent(self):
        manifest = hot3.Store(self.run).load()   # 损坏会在这里抛
        for name, entry in manifest["composition"]["files"].items():
            disk = hot3.disk_digest(self.run / name)
            self.assertEqual(disk, entry.get("sha"), "%s 的磁盘字节不等于活动组合" % name)
        return manifest

    def test_crash_at_every_step_reenters_to_a_whole_generation(self):
        for index, (step, when) in enumerate([("reserve", "after"), ("write", "after"), ("publish", "after"),
                                              ("activate", "after"), ("commit", "between"), ("commit", "after")]):
            with self.subTest(step=step + ":" + when):
                self._fresh_change(100 + index)
                before = self._consistent()["generation"]
                code, out = self.cli(self.a, "--reason", "crash-%d" % index, "--files", "zusage.py", "turn-stats.js",
                                     "domain-git.cjs", fault={step + ":" + when: {"kind": "crash", "code": 70}})
                self.assertEqual(code, 70, out)
                # 重入两次：第一次按日志接管恢复，第二次无事可做
                self.cli(self.b, "--recover", "--reason", "re-1")
                manifest = self._consistent()
                self.cli(self.b, "--recover", "--reason", "re-2")
                again = self._consistent()
                self.assertEqual(again["generation"], manifest["generation"])
                self.assertEqual(again["pending"], [], "两次重入后没有未决事务")
                self.assertIn(manifest["generation"], (before, before + 1), "落在完整的旧代或新代")
                expect = ("OMEGA = %d" % (100 + index)).encode()
                self.assertEqual(expect in (self.run / "zusage.py").read_bytes(), manifest["generation"] == before + 1,
                                 "代次前进了磁盘才是新字节，否则必须是旧字节")
                for tx_id in manifest["pending"]:
                    self.assertIn(hot3.Store(self.run).read_tx(tx_id).get("outcome"), (None, "RECOVERY_REQUIRED"))

    def test_a_dead_owner_is_taken_over_and_a_reused_pid_does_not_count_as_alive(self):
        """T03：持锁进程退出后别的会话能接管（无永久死锁）；PID 复用（启动时刻不同）不算所有者在。"""
        self._fresh_change(7)
        code, out = self.cli(self.a, "--reason", "crash", "--files", "zusage.py", fault={"activate:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        store = hot3.Store(self.run)
        manifest = store.load()
        self.assertEqual(len(manifest["pending"]), 1)
        tx = store.read_tx(manifest["pending"][0])
        self.assertIn(b"OMEGA = 7", (self.run / "zusage.py").read_bytes())
        # 所有者的 PID 被别的进程复用：启动时刻对不上 → 仍按不在处理
        # 伪造的启动时刻要随平台的登记形态：POSIX 是 ps lstart 文本，Windows 是进程创建时间的数字串
        # （数字记录才走相等比对；文本记录在 Windows 上解析不出时刻，按「证明不了它不在」当作还活着，每日巡检 2026-12-31）
        tx["owner"] = dict(tx["owner"], pid=os.getpid(), nonce="ghost",
                            startedAt="1" if os.name == "nt" else "Thu Jan  1 00:00:00 1970")
        store.write_tx(tx)
        _write(self.b, "turn-stats.js", b"var TS = 8;\n")
        code, report, out = self.run_json(self.b, ["--reason", "after-crash", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        self.assertEqual(self._consistent()["pending"], [])
        self.assertIn(b"OMEGA = 7", (self.run / "zusage.py").read_bytes(), "崩溃前已落盘的那一代被确认提交")
        self.assertIn(b"var TS = 8;", (self.run / "turn-stats.js").read_bytes())
        taken = [t for t in (self.run / ".main-gen" / "hot3" / "tx").glob("*.json")
                 if any(p["phase"] == "TAKEOVER" for p in json.loads(t.read_text(encoding="utf-8"))["phases"])]
        self.assertTrue(taken, "接管记进了日志")

    def test_a_live_owner_is_never_taken_over_even_with_an_expired_lease_and_a_dead_one_is(self):
        """T03：所有者进程还在就等它（租约过期也不接管——取证可能要几十秒）；进程不在才接管，无永久死锁。"""
        self._fresh_change(9)
        code, out = self.cli(self.a, "--reason", "crash", "--files", "zusage.py", fault={"activate:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        store = hot3.Store(self.run)
        manifest = store.load()
        tx = store.read_tx(manifest["pending"][0])
        tx["owner"] = {"pid": os.getpid(), "nonce": "other-session", "startedAt": hot3._process_started(os.getpid())}
        tx["leaseUntil"] = time.time() + 999
        store.write_tx(tx)
        _write(self.b, "turn-stats.js", b"var TS = 10;\n")
        code, report, out = self.run_json(self.b, ["--reason", "blocked", "--files", "turn-stats.js", "--wait", "0"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "PENDING_TX", "所有者仍在且租约有效：不抢占")
        tx["leaseUntil"] = time.time() - 1
        store.write_tx(tx)
        code, report, out = self.run_json(self.b, ["--reason", "lease-expired", "--files", "turn-stats.js", "--wait", "0"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "PENDING_TX", "租约过期但进程还在：仍然等它（两个进程不驱动同一个事务）")
        self.assertEqual(store.read_tx(tx["txId"]).get("fence"), tx["fence"], "在途事务的 fence 没被换掉")
        # 带了等待窗：在锁外等它，等满窗口仍不到终态才有界地报 PENDING_TX（不无限等、不接管）
        began = time.time()
        code, report, out = self.run_json(self.b, ["--reason", "waited", "--files", "turn-stats.js", "--wait", "1"])
        self.assertEqual((code, report["outcome"]), (1, "PENDING_TX"), out)
        self.assertRegex(report["message"], r"等了 1 秒")
        self.assertGreaterEqual(time.time() - began, 0.9)
        self.assertEqual(store.read_tx(tx["txId"]).get("fence"), tx["fence"], "等的过程中事务没被碰")
        code, report, out = self.run_json(self.b, ["--recover", "--dry-run"])
        self.assertEqual(report["recovery"]["txs"][0]["action"], "none", "recover 对活着的所有者同样不动手")
        gone = subprocess.Popen([sys.executable, "-c", "pass"]); gone.wait()   # 一个确定已经退出的进程
        tx["owner"] = {"pid": gone.pid, "nonce": "other-session", "startedAt": hot3._process_started(gone.pid)}
        store.write_tx(tx)
        code, report, out = self.run_json(self.b, ["--reason", "owner-gone", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        self.assertEqual(self._consistent()["pending"], [])
        self.assertIn(b"var TS = 10;", (self.run / "turn-stats.js").read_bytes())

    def test_disk_full_and_locked_targets_fail_boundedly_and_leave_the_old_generation(self):
        """T05：写盘失败（盘满／占用）→ 有界失败、按前镜像回滚、旧代完整可启动。"""
        self._fresh_change(11)
        code, out = self.cli(self.a, "--reason", "ok", "--files", "zusage.py")
        self.assertEqual(code, 3, out)
        before = (self.run / "zusage.py").read_bytes()
        gen = self._consistent()["generation"]
        self._fresh_change(12)
        real_install = deploy_hot.install_file

        def full_disk(step, *args, **kw):
            raise OSError(errno.ENOSPC, "No space left on device")
        with mock.patch.object(deploy_hot, "install_file", full_disk):
            code, report, out = self.run_json(self.a, ["--reason", "full", "--files", "zusage.py"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "ROLLED_BACK")
        self.assertEqual((self.run / "zusage.py").read_bytes(), before, "旧字节原样")
        self.assertEqual(self._consistent()["generation"], gen)
        # 第二个文件写失败：第一个已写入的按前镜像还原（联动恢复）
        calls = {"n": 0}

        def second_fails(step, *args, **kw):
            calls["n"] += 1
            if calls["n"] == 2:
                raise OSError(errno.ENOSPC, "No space left on device")
            return real_install(step, *args, **kw)
        self._fresh_change(13)
        _write(self.a, "turn-stats.js", b"var TS = 13;\n")   # 两个文件都变：先写的成功、第二个失败
        with mock.patch.object(deploy_hot, "install_file", second_fails):
            code, report, out = self.run_json(self.a, ["--reason", "half", "--files", "zusage.py", "turn-stats.js"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "ROLLED_BACK")
        self.assertEqual((self.run / "zusage.py").read_bytes(), before, "先写成功的文件被还原")
        self.assertEqual(self._consistent()["generation"], gen)
        self.assertEqual(self.store()["pending"], [])

    def test_a_corrupted_manifest_refuses_to_execute(self):
        """T05／T10：损坏的权威清单拒绝执行（不猜、不重建），磁盘不动。"""
        path = self.run / ".main-gen" / "hot3" / "store.json"
        good = path.read_bytes()
        path.write_bytes(good[:-40])
        code, report, out = self.run_json(self.a, ["--reason", "x", "--files", "zusage.py"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "CORRUPT")
        path.write_bytes(good)

    @needs_symlink
    def test_an_object_that_is_a_symlink_to_the_outside_is_refused(self):
        """T10：越界／符号链接——把一个对象换成指向外部的符号链接，按损坏拒绝（不读穿链接）。"""
        self._fresh_change(21)
        store = hot3.Store(self.run)
        obj = store.object_path(self.store()["composition"]["files"]["zusage.py"]["sha"])
        os.chmod(obj, 0o644)
        obj.unlink()
        outside = self.base / "outside.bin"
        outside.write_bytes(b"var PWNED = 1;\n")
        os.symlink(outside, obj)
        code, report, out = self.run_json(self.a, ["--reason", "x", "--files", "zusage.py"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "CORRUPT")


class Hot3DiagnosticsTests(Hot3Fixture):
    def test_conflicts_lists_pending_candidates_and_never_writes(self):
        """--conflicts 只读：列出各任务最新候选的 shadow 组合结果与冲突单元，不写任何东西。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "zusage.py", PY_BASE.replace(b"return 'base'", b"return 'from-a'"))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        _write(b, "zusage.py", PY_BASE.replace(b"return 'base'", b"return 'from-b'"))
        code, report, out = self.run_json(b, ["--reason", "b", "--files", "zusage.py"])
        self.assertEqual(report["outcome"], "CONFLICT")
        path = self.base / "c.json"
        before = sorted(str(p) for p in (self.run / ".main-gen" / "hot3").rglob("*"))
        code, report, out = self.run_json(b, ["--conflicts"])
        self.assertEqual(code, 0, out)
        cands = report["recovery"]["candidates"]
        self.assertEqual(len(cands), 1)
        self.assertEqual(cands[0]["task"]["taskId"], self.task_id(b))
        self.assertFalse(cands[0]["ok"])
        self.assertEqual(cands[0]["conflicts"][0]["file"], "zusage.py")
        self.assertEqual(sorted(str(p) for p in (self.run / ".main-gen" / "hot3").rglob("*")), before, "只读诊断不写")
        status = self.status(b)
        self.assertIn(self.task_id(b), status["recovery"]["candidates"])

    def test_verify_reports_drift_and_pending_transactions(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 41"))
        code, report, out = self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "PASS", report)
        _write(self.run, "turn-stats.js", b"var TS = 999;\n")
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "EXTERNAL_WRITE")
        _write(self.run, "turn-stats.js", TS_BASE)
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 42"))
        code, out = self.cli(a, "--reason", "crash", "--files", "zusage.py", fault={"reserve:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "RECOVERY_REQUIRED")
        code, report, out = self.run_json(a, ["--recover", "--dry-run"])
        self.assertEqual(report["recovery"]["txs"][0]["plan"], "compensate", "干跑只报告会怎么做")
        self.assertEqual(len(self.store()["pending"]), 1, "干跑不推进")
        code, report, out = self.run_json(a, ["--recover", "--reason", "go"])
        self.assertEqual(report["outcome"], "ROLLED_BACK", "没写过盘的事务按日志干净地作废")
        self.assertEqual(self.store()["pending"], [])

    def test_undo_last_returns_to_the_previous_trusted_composition(self):
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "zusage.py", PY_BASE.replace(b"ALPHA = 1", b"ALPHA = 61"))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        trusted = (self.run / "zusage.py").read_bytes()
        _write(b, "turn-stats.js", b"var TS = 62;\n")
        _write(b, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 62"))
        self.run_json(b, ["--reason", "b", "--files", "zusage.py", "turn-stats.js"])
        self.assertEqual(self.store()["generation"], 2)
        code, report, out = self.run_json(a, ["--undo-last", "--reason", "emergency"])
        self.assertEqual(code, 3, out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), trusted, "回到上一可信组合")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), TS_BASE)
        manifest = self.store()
        self.assertEqual(manifest["tasks"][self.task_id(b)]["state"], "suspended", "之后出现的任务被停用而不是删掉")
        code, report, out = self.run_json(a, ["--undo-last", "--reason", "again"])
        self.assertEqual(code, 3, out)   # 再退一层回到采纳时的基线代
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE)
        self.assertEqual(self.store()["tasks"][self.task_id(a)]["state"], "suspended")
        code, report, out = self.run_json(a, ["--undo-last", "--reason", "again"])
        self.assertEqual(report["outcome"], "NO_PREVIOUS", "被否定的那一代不回可信栈：退到基线就没有更早的了")

    def test_dry_run_previews_linked_impact_of_a_rollback(self):
        """dry-run 预告联动影响：会改哪些文件、哪些依赖方会被牵动。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "turn-stats.js", b"var TS = 71;\n")
        self.run_json(a, ["--reason", "a1", "--files", "turn-stats.js"])
        _write(a, "turn-stats.js", b"var TS = 72;\n")
        self.run_json(a, ["--reason", "a2", "--files", "turn-stats.js"])
        _write(b, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 73"))
        code, report, out = self.run_json(b, ["--reason", "b3", "--depends", "wt-a", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        code, report, out = self.run_json(a, ["--rollback", "--reason", "dry", "--dry-run"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "BLOCKED_DEPENDENCY")
        self.assertEqual([c["task"] for c in report["detail"]["chain"]], [self.task_id(b)])
        code, report, out = self.run_json(a, ["--rollback", "--reason", "dry", "--dry-run", "--with-dependents"])
        self.assertEqual(code, 1, out + "｜b 没有上一个修订：联合事务也不成立，且什么都没写")
        self.assertIn(b"var TS = 72;", (self.run / "turn-stats.js").read_bytes())


class Hot3RandomWalkTests(Hot3Fixture):
    """B02：固定种子随机 100 步（发布／回滚／暂停／恢复／还原），逐步与独立参考模型对拍；同种子重放结果相同。"""

    LINES = 10
    TS = b"".join(b"var T%d = 0;\n" % i for i in range(10))

    def _model_file(self, cur, active):
        return "".join("var T%d = %s;\n" % (i, cur[i] if active[i] and cur[i] is not None else 0) for i in range(self.LINES))

    def _walk(self, seed, steps, reverse=False):
        """走一条随机操作序列，逐步与独立参考模型对拍。reverse=True 时工作树按倒序建立（规范顺序不同的另一组
        taskId），同一条操作序列的终态内容必须相同。"""
        import random
        rng = random.Random(seed)
        order = range(self.LINES - 1, -1, -1) if reverse else range(self.LINES)
        trees = [None] * self.LINES
        for k in order:
            trees[k] = self.wt("walk-%d" % k)
        cur, prev, active, known = [None] * self.LINES, [None] * self.LINES, [True] * self.LINES, [False] * self.LINES
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), self._model_file(cur, active).encode())
        ops = []
        for step in range(steps):
            i = rng.randrange(self.LINES)
            op = rng.choice(("publish", "publish", "rollback", "suspend", "resume"))
            ops.append((op, i))
            tree = trees[i]
            if op == "publish":
                value = rng.choice([0, rng.randrange(1, 500)])   # 0＝还原到分叉点（贡献退栈）
                lines = ["var T%d = %d;\n" % (k, value if k == i else 0) for k in range(self.LINES)]
                _write(tree, "turn-stats.js", "".join(lines).encode())
                code, report, out = self.run_json(tree, ["--reason", "w", "--files", "turn-stats.js"])
                self.assertIn(code, (0, 3), (step, op, i, out))
                if value == 0:
                    prev[i], cur[i] = cur[i], None
                else:
                    prev[i], cur[i] = cur[i], value
                active[i] = True
                known[i] = known[i] or report.get("tx") is not None   # 只有真提交过才算登记
            elif op == "rollback":
                code, report, out = self.run_json(tree, ["--rollback", "--reason", "w"])
                if not known[i]:
                    self.assertEqual((code, report["outcome"]), (1, "UNREGISTERED"), (step, op, i))
                elif not active[i]:
                    self.assertEqual((code, report["outcome"]), (1, "ABORTED"), (step, op, i, out))   # 停用的任务先 --resume
                elif prev[i] is None:
                    self.assertEqual((code, report["outcome"]), (1, "NO_PREVIOUS"), (step, op, i, out))
                else:
                    self.assertIn(code, (0, 3), (step, op, i, out))
                    prev[i], cur[i] = cur[i], prev[i]
            elif op == "suspend":
                code, report, out = self.run_json(tree, ["--suspend", "--reason", "w"])
                self.assertIn(code, (0, 3) if known[i] else (1,), (step, op, i, out))
                active[i] = False
            else:
                code, report, out = self.run_json(tree, ["--resume", "--reason", "w"])
                self.assertIn(code, (0, 3) if known[i] else (1,), (step, op, i, out))
                active[i] = True
            expected = self._model_file(cur, active).encode()
            self.assertEqual((self.run / "turn-stats.js").read_bytes(), expected, (step, op, i, "逐步对比独立参考模型"))
            manifest = self.store()
            vector = set(manifest["composition"]["tasks"])
            want = {self.task_id(trees[k]) for k in range(self.LINES) if active[k] and cur[k] is not None}
            self.assertEqual(vector, want, (step, op, i, "任务向量与模型一致"))
            registered = {self.task_id(trees[k]) for k in range(self.LINES) if known[k]}
            self.assertTrue(registered <= set(manifest["tasks"]), (step, op, i))
        return hashlib.sha256((self.run / "turn-stats.js").read_bytes()).hexdigest(), ops

    def test_fixed_seed_random_walk_matches_the_reference_model_step_by_step(self):
        self.adopt(self.repo)
        digest_a, ops = self._walk(1047, 100)
        self.setUp()
        self.adopt(self.repo)
        digest_b, ops_b = self._walk(1047, 100, reverse=True)
        self.assertEqual(ops, ops_b, "固定种子重放：同一条操作序列")
        self.assertEqual(digest_a, digest_b, "反序建立工作树（规范顺序不同）走完，终态内容相同")


class Hot3EvidenceTests(Hot3Fixture):
    """T07／T08／T06：回执按事务与实例对账，逐窗口列账；热更关闭／旧引导层时明确待重启，不提前装配。"""

    def test_another_publishers_activation_does_not_satisfy_our_wait(self):
        """T07：A 等自己那组的回执时，B 把另一组换代了、渲染端也重载了——A 不误报成功，各有独立回执。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 61"))
        _write(b, "domain-settings.cjs", DOMAIN_SETTINGS.replace(b"api: {}", b"api: { x: 1 }"))
        self.sup.stall.add("git")
        code, report, out = self.run_json(a, ["--reason", "a", "--wait", "0", "--files", "domain-git.cjs"],
                                          renderer=lambda n, p: (True, [{"url": "p1", "gen": 9, "digest": "unrelated"}]))
        self.assertEqual(code, 3, out)
        self.assertEqual(report["outcome"], "UNVERIFIED", "渲染端的重载与别组的换代都不是 A 这次事务的回执")
        self.assertEqual(report["evidence"]["domains"]["git"]["result"], "NO_EVIDENCE")
        code, report, out = self.run_json(b, ["--reason", "b", "--files", "domain-settings.cjs"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["outcome"], "ACTIVE", "B 自己的回执齐了才是成功")
        self.assertEqual(report["evidence"]["domains"]["settings"]["result"], "HOT_LOADED")
        self.assertNotIn("git", report["evidence"]["domains"])
        # A 追平：监督核后来处理了它的清单
        self.sup.stall.discard("git")
        self.sup.gen["git"] = 2
        self.sup.outcome["git"] = (self.sup.published[0][2], "ACTIVE")
        self.sup.digest["git"] = (self.sup._digest(("domain-git.cjs",)), self.sup.published[0][2], self.sup.published[0][3])
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "PASS", report)

    def test_renderer_evidence_accounts_every_window_separately(self):
        """T08：多窗口逐个对账——已换的、后台没换的、已关闭的、新开的各列各的；旧证据不通用。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "src/overlay/01-part-a.js", PART_A.replace(b"var A = 1;", b"var A = 3;"))
        old = hot3.bytes_digest(self.overlay)
        rows = {"now": [{"url": "http://host/p1", "gen": 1, "digest": old}, {"url": "http://host/p2", "gen": 1, "digest": old}]}
        calls = {"n": 0}

        def probe(node, port):
            calls["n"] += 1
            if calls["n"] == 1:   # 部署前快照：p1、p2 两窗（之后 p2 关闭、p3 新开）
                return True, [{"url": "http://host/p1", "gen": 1, "digest": old}, {"url": "http://host/p2", "gen": 1, "digest": old}]
            return True, list(rows["now"])
        code, report, out = self.run_json(a, ["--reason", "a", "--wait", "0", "--files", "overlay.js"], renderer=probe)
        self.assertEqual(code, 3, out)
        windows = report["evidence"]["renderer"]["windows"]
        self.assertEqual((windows["verified"], windows["pending"], windows["gone"]), ([], ["http://host/p1", "http://host/p2"], []))
        new = hot3.Store(self.run).load()["composition"]["files"]["overlay.js"]["sha"]
        rows["now"] = [{"url": "http://host/p1", "gen": 2, "digest": new}, {"url": "http://host/p3", "gen": 1, "digest": old}]
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "PASS")
        # 再发一次，渲染端此时一窗已换、一窗新开未换、一窗已关：不强判成功
        _write(a, "src/overlay/01-part-a.js", PART_A.replace(b"var A = 1;", b"var A = 4;"))
        latest = deploy_hot.assemble_bundle_from_tree(a, "overlay.js")[0]
        rows["now"] = [{"url": "http://host/p1", "gen": 3, "digest": hot3.bytes_digest(latest)},
                       {"url": "http://host/p3", "gen": 1, "digest": old}]
        calls["n"] = 0   # 这次部署前的快照里 p2 还在：部署后它关了、p3 新开
        code, report, out = self.run_json(a, ["--reason", "a2", "--wait", "0", "--files", "overlay.js"], renderer=probe, check=None)
        row = report["evidence"]["renderer"]
        self.assertEqual(row["state"], "VERIFIED", "至少一窗实际加载的字节摘要等于组合；其余窗口单列")
        self.assertEqual(row["windows"]["verified"], ["http://host/p1"])
        self.assertEqual(row["windows"]["pending"], ["http://host/p3"])
        self.assertEqual(row["windows"]["gone"], ["http://host/p2"])

    def test_t08_a_host_that_changed_session_mid_deploy_is_judged_by_the_new_session(self):
        """T08「宿主换 session」：部署途中宿主重启——上一个 session 的回执只算「曾成功」；现在 session 在用的摘要
        等于这次的清单才算仍有效，不等如实待验证；上一个 session 给过失败结论的照失败补偿。旧证据不通用。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        self.sup.receipts = True
        real_collect = hot3.Coordinator._collect_evidence

        def restart_then_collect(co, tx, wait=None):
            self.assertTrue((self.run / ".main-gen" / "receipts" / (tx["txId"] + ".json")).is_file(), "上一个 session 的回执已落")
            self.sup.restart()
            return real_collect(co, tx, wait)
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 61"))
        with mock.patch.object(hot3.Coordinator, "_collect_evidence", restart_then_collect):
            code, report, out = self.run_json(a, ["--reason", "s1", "--wait", "0", "--files", "domain-git.cjs"])
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
        row = report["evidence"]["domains"]["git"]
        self.assertIs(row["boot_identity_equal"], False, "点名前后不是同一个宿主进程")
        self.assertEqual(row["staleReceipt"], {"instance": "inst-fake-1", "state": "ACTIVE"})
        self.assertEqual(row["runtime_instance_id"], "inst-fake-2")
        self.assertTrue(report["evidence"]["hostSession"]["changed"])
        self.assertIn("宿主换了 session", report["message"], out)

        # 新 session 在用的摘要不是这次的（比如它启动时回退到了上一代）：上一个 session 的「成功」不能顶替现在
        def restart_on_other_bytes(co, tx, wait=None):
            self.sup.restart(active={"git": "f" * 64})
            return real_collect(co, tx, wait)
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 62"))
        with mock.patch.object(hot3.Coordinator, "_collect_evidence", restart_on_other_bytes):
            code, report, out = self.run_json(a, ["--reason", "s2", "--wait", "0", "--files", "domain-git.cjs"])
        self.assertEqual((code, report["outcome"]), (3, "UNVERIFIED"), out)
        row = report["evidence"]["domains"]["git"]
        self.assertEqual((row["result"], row["staleReceipt"]["state"]), ("NO_EVIDENCE", "ACTIVE"), out)
        self.assertIn(b"cap: 62", (self.run / "domain-git.cjs").read_bytes(), "字节已落盘、事务已提交，只是当前 session 的在用情况证实不了")
        # 上一个 session 对这份字节给的是失败结论，随后宿主重启：照失败补偿（同一份字节被健康检查否过，宁可信其有）
        self.sup.reject.add("git")

        def restart_after_reject(co, tx, wait=None):
            receipt = json.loads((self.run / ".main-gen" / "receipts" / (tx["txId"] + ".json")).read_text(encoding="utf-8"))
            self.assertEqual(receipt["state"], "REJECTED")
            self.sup.restart()
            return real_collect(co, tx, wait)
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 63"))
        with mock.patch.object(hot3.Coordinator, "_collect_evidence", restart_after_reject):
            code, report, out = self.run_json(a, ["--reason", "s3", "--wait", "0", "--files", "domain-git.cjs"])
        self.assertEqual((code, report["outcome"]), (1, "ROLLED_BACK"), out)
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), DOMAIN_GIT.replace(b"cap: 60", b"cap: 62"), "回到上一代字节")
        self.assertEqual(self.store()["pending"], [])
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["recovery"]["drift"], [], out)

    def test_hot_reload_off_or_an_old_bootstrap_says_restart_required_without_assembling_early(self):
        """T06：运行中的引导层登记的组文件集与磁盘不同（引导层已更新、进程未重启）→ 明确待重启，不发清单。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 62"))
        self.sup.digest["git"] = ("", "boot-1", 1)
        real = self.sup.evidence

        def old_bootstrap(run_dir=None):
            data = real(run_dir)
            data["groups"]["git"]["files"] = [{"name": "domain-git.cjs", "sha256": ""}, {"name": "domain-git-old.cjs", "sha256": ""}]
            data["protocol"] = 1
            return data
        with mock.patch.object(deploy_hot, "_read_gen_evidence", old_bootstrap), \
                mock.patch.object(deploy_hot, "live_supervisor", lambda run_dir, alive=None: old_bootstrap(run_dir)):
            code, report, out = self.run_json(a, ["--reason", "a", "--wait", "0", "--files", "domain-git.cjs"])
        self.assertEqual(code, 3, out)
        self.assertEqual(report["outcome"], "RESTART_REQUIRED")
        self.assertIn(b"cap: 62", (self.run / "domain-git.cjs").read_bytes(), "文件已落盘")
        self.assertFalse((self.run / ".main-gen" / "ready" / "git.json").exists(), "没有发布清单：不提前装配")
        self.assertFalse((self.run / ".main-gen" / "receipts").exists())

    def test_epochs_are_reserved_without_the_clock_even_when_it_goes_backwards(self):
        """T01：发布侧的 epoch 取持久高水位 +1，不看时钟：同毫秒双发布、时钟倒退都严增。"""
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        manifest = store.load()
        manifest["epochs"] = {"git": 5000}
        store.save(manifest)
        _write(self.run, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: %d" % 1))
        from runtime_lock import publish_domain_ready as real_publish
        with mock.patch.object(hot3.time, "time", return_value=0.5):   # 时钟倒退到 1970：毫秒时钟远小于高水位
            first = real_publish(self.run, "git", ["domain-git.cjs"], source="dev")
            _write(self.run, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: %d" % 2))
            second = real_publish(self.run, "git", ["domain-git.cjs"], source="dev")
        self.assertEqual((first["epoch"], second["epoch"]), (5001, 5001), "不带 epoch 的发布只保证大于高水位；严格递增由协议的预留保证")
        co = coordinator(self.run, tool_dir=self.repo)
        self.assertEqual(co._next_epoch(manifest, "git"), 5002, "盘上还有一份 epoch 5001 的清单没消费：必须超过它")
        manifest["epochs"]["git"] = co._next_epoch(manifest, "git")
        self.assertEqual(co._next_epoch(manifest, "git"), 5003, "同毫秒再来一次：高水位 +1，不依赖时钟")


HARNESS = r"""
"use strict";
const { createMainRuntime } = require(process.argv[2]);
const here = process.argv[3], fs = require("fs"), path = require("path");
const rt = createMainRuntime({
  here, fs, compile: (text, name) => new Function("module", "exports", "__dirname", "__filename", "require", "__zusageBind",
    text + "\n//# sourceURL=" + name),
  services: { LOG() {} }, identity: () => ({ pid: process.pid, startedAt: 1 }),
  hotReloadAllowed: () => { try { return JSON.parse(fs.readFileSync(path.join(here, "config.json"), "utf8")).hot_reload !== false; } catch (e) { return true; } },
  groups: [{ id: "git", files: ["domain-git.cjs"], services: ["LOG"], drainMs: 200 }],
});
rt.boot();
const timer = setInterval(() => {
  if (fs.existsSync(path.join(here, "stop"))) { clearInterval(timer); rt.shutdown(); return; }
  rt.tick();
}, 100);
"""


@unittest.skipUnless(real_node(), "需要 node")
class Hot3RealSupervisorTests(Hot3Fixture):
    """真 node 进程跑真 main-supervisor.cjs：按事务的回执、fence、epoch 高水位、热更关闭时的待重启。"""

    def setUp(self):
        super().setUp()
        script = _write(self.base, "supervisor-harness.cjs", HARNESS.encode("utf-8"))
        # 经 real_node() 解析：PATH 上没有 node 时是宿主自带的 ZCode.exe，要带 ELECTRON_RUN_AS_NODE=1 才是 node
        self.proc = subprocess.Popen([NODE, str(script), str(ROOT / "main-supervisor.cjs"), str(self.run)],
                                     stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     env=node_env(), creationflags=deploy_hot._NO_WINDOW)
        self.addCleanup(self._stop)
        self.evidence_path = self.run / ".main-gen" / "evidence.json"
        deadline = time.time() + 20
        while not self.evidence_path.is_file() and time.time() < deadline and self.proc.poll() is None:
            time.sleep(0.05)
        self.assertTrue(self.evidence_path.is_file(), "监督核没有落盘证据：" + self._stderr())
        _write(self.run, "inject-main.cjs", ('const MAIN_DOMAINS = [\n  { id: "git", files: ["domain-git.cjs"], services: ["LOG"], deps: {} },\n];\n').encode("utf-8"))
        self.adopt(self.repo)
        self.a = self.wt("wt-a")

    def _stop(self):
        try:
            if self.proc.poll() is None:
                _write(self.run, "stop", b"")
                try:
                    self.proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    self.proc.kill()
                    self.proc.wait(timeout=10)
        finally:
            for stream in (self.proc.stdout, self.proc.stderr):
                stream.close()

    def _stderr(self):
        return "" if self.proc.poll() is None else (self.proc.stderr.read() or b"").decode("utf-8", "replace")

    def test_a_domain_change_is_hot_loaded_with_a_receipt_for_exactly_our_transaction(self):
        _write(self.a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 61"))
        code, out = self.cli(self.a, "--reason", "e2e", "--wait", "10", "--files", "domain-git.cjs", "--report-json", str(self.base / "r.json"))
        self.assertEqual(code, 0, out)
        report = json.loads((self.base / "r.json").read_text(encoding="utf-8"))
        self.assertEqual(report["outcome"], "ACTIVE", out)
        self.assertIn("HOT_LOADED（第 2 代", out)
        tx_id = report["tx"]["txId"]
        receipt = json.loads((self.run / ".main-gen" / "receipts" / (tx_id + ".json")).read_text(encoding="utf-8"))
        self.assertEqual((receipt["state"], receipt["generation"], receipt["group"]), ("ACTIVE", 2, "git"))
        self.assertEqual(receipt["fence"], report["tx"]["fence"])
        self.assertEqual(receipt["composition"], report["composition"]["vectorDigest"])
        self.assertEqual(receipt["identity"]["pid"], self.proc.pid)
        evidence = json.loads(self.evidence_path.read_text(encoding="utf-8"))
        self.assertEqual((evidence["protocol"], evidence["identity"]["pid"]), (2, self.proc.pid))
        self.assertTrue(all(v == 0 for v in receipt["oldResources"].values()), "旧代资源归零进回执")
        self.assertLess(report["timings"]["health_ms"], 2000, "就绪目录监听让换代不再等热更节拍")
        latency = report["evidence"]["domains"]["git"]
        self.assertEqual(latency["withinMsBasis"], "recorded", out)   # 回执是监督核换代时自己写的：直测值，不是取证上界
        self.assertTrue(0 <= latency["withinMs"] < 5000, out)
        self.assertIn("，动盘后 %dms 生效" % latency["withinMs"], out)
        code, out = self.cli(self.a, "--verify")
        self.assertIn("PASS", out)

    def test_hot_reload_off_defers_the_swap_and_the_deploy_says_restart_required(self):
        _write(self.run, "config.json", b'{"hot_reload": false}\n')   # 显式关闭热更（配置布尔三态：只有 false 才是关）
        _write(self.a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 63"))
        code, out = self.cli(self.a, "--reason", "off", "--wait", "2", "--files", "domain-git.cjs", "--report-json", str(self.base / "r.json"))
        self.assertEqual(code, 3, out)
        report = json.loads((self.base / "r.json").read_text(encoding="utf-8"))
        self.assertEqual(report["outcome"], "RESTART_REQUIRED")
        self.assertIn(b"cap: 63", (self.run / "domain-git.cjs").read_bytes())
        evidence = json.loads(self.evidence_path.read_text(encoding="utf-8"))
        self.assertEqual(evidence["groups"]["git"]["generation"], 1, "热更关闭：监督核连清单都不核对，没有装配")
        self.assertIsNone(evidence["groups"]["git"]["lastOutcome"])
        _write(self.run, "config.json", b'{}\n')   # 重新打开后下一拍补上
        deadline = time.time() + 10
        while time.time() < deadline:
            evidence = json.loads(self.evidence_path.read_text(encoding="utf-8"))
            if evidence["groups"]["git"]["generation"] == 2:
                break
            time.sleep(0.1)
        self.assertEqual(evidence["groups"]["git"]["generation"], 2)


class Hot3PythonClosureTests(Hot3Fixture):
    """P01／P04：常驻闭包从已部署字节用 AST 算出来（不执行任何 Python）；真 zusage serve 的 ready 记录不动 stdout。"""

    def test_python_closure_is_derived_from_deployed_bytes_without_executing_them(self):
        rt = self.base / "plain-rt"
        _write(rt, "zusage.py", b'raise SystemExit("must never be executed")\nimport token_pricing\n'
                               b'try:\n    import usage_stats  # optional, guarded\nexcept ImportError:\n    pass\n')
        _write(rt, "token_pricing.py", b"import usage_stats\nfrom usage_stats import x\n")
        _write(rt, "usage_stats.py", b"import json, os\n")
        _write(rt, "unrelated.py", b"import zusage\n")   # 别人导入入口不算进入口闭包
        self.assertEqual(deploy_hot.python_closure(rt), ["token_pricing.py", "usage_stats.py", "zusage.py"])
        self.assertEqual(deploy_hot.write_py_closure(rt), ["token_pricing.py", "usage_stats.py", "zusage.py"])
        row = json.loads((rt / ".main-gen" / "py-closure.json").read_text(encoding="utf-8"))
        self.assertEqual((row["entry"], row["schema"]), ("zusage.py", 1))
        self.assertEqual(sorted(p.name for p in (rt / ".main-gen").iterdir()), ["py-closure.json"], "不产生别的东西")

    def test_a_hot3_deploy_of_any_closure_file_registers_the_closure(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 5"))
        code, report, out = self.run_json(a, ["--reason", "py", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        row = json.loads((self.run / ".main-gen" / "py-closure.json").read_text(encoding="utf-8"))
        self.assertEqual(row["files"], ["zusage.py"])   # 夹具的 zusage.py 没有本地导入：闭包只有入口

    def test_real_kernel_closure_and_ready_record(self):
        """真内核：闭包按 AST 展开；serve 起来写 ready（nonce／协议／加载摘要／字节码归属），stdout 逐字节不变；
        只 import 不起 serve 的路径（CLI／MCP）不写任何东西。"""
        import shutil
        rt = self.base / "kernel-rt"
        rt.mkdir()
        home = self.base / "kernel-home"
        home.mkdir()
        for name in ("zusage.py", "usage_stats.py", "token_pricing.py", "token_rate.py", "runtime_lock.py"):
            shutil.copy2(ROOT / name, rt / name)
        closure = deploy_hot.python_closure(rt)
        self.assertEqual(closure, ["token_pricing.py", "usage_stats.py", "zusage.py"], "真实内核的本地闭包")
        deploy_hot.write_py_closure(rt)
        # 隔离必须两个入口都指过来：Windows 的 Path.home()／ntpath.expanduser 读 USERPROFILE、不看 HOME（只设 HOME 时
        # 子进程照样读到真实的 ~/.zcode：配置、用量库，价表缓存也落在真实数据目录）——每日巡检 2026-12-25 WDA-484。
        # 临时目录里的 config.json 再关掉价表联网（同 tests/test_serve_stdio.py）：回归不出网、不写任何缓存。
        (rt / "config.json").write_text('{"pricing": {"fetch": false}}', encoding="utf-8")
        env = dict(os.environ, HOME=str(home), USERPROFILE=str(home), PYTHONDONTWRITEBYTECODE="1")

        def run(args, feed=b"", timeout=30):
            proc = subprocess.Popen([sys.executable, "-B", "-m", "zusage", *args], cwd=str(rt), stdin=subprocess.PIPE,
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, creationflags=deploy_hot._NO_WINDOW)
            out, err = proc.communicate(feed, timeout=timeout)
            return proc.returncode, out, err

        ready_dir = rt / ".main-gen" / "py-ready"
        self.assertFalse(ready_dir.exists(), "只 import 不写 ready")
        code, out, err = run(["serve"], b'{"sids":[]}\n', timeout=60)
        self.assertEqual(code, 0, err[-300:])
        rows = [line for line in out.split(b"\n") if line]
        self.assertEqual(len(rows), 1, "一条请求一行响应，stdout 没有多余的行：%r" % out[:200])
        self.assertIsInstance(json.loads(rows[0]), dict)
        self.assertEqual(json.loads(rows[0]).get("error", "")[:40] or "", "", "空库也能回一帧（或带 error 的对象）: %s" % rows[0][:120])
        self.assertFalse(ready_dir.exists() and list(ready_dir.glob("*.json")), "退出后 ready 记录自清")
        # 常驻期间记录在：起进程、等记录、读内容、再关
        proc = subprocess.Popen([sys.executable, "-B", "-m", "zusage", "serve"], cwd=str(rt), stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, creationflags=deploy_hot._NO_WINDOW)
        try:
            deadline = time.time() + 20
            records = []
            while time.time() < deadline and not records:
                records = list(ready_dir.glob("*.json")) if ready_dir.is_dir() else []
                time.sleep(0.05)
            self.assertEqual(len(records), 1, "每个常驻实例一份 ready 记录")
            row = json.loads(records[0].read_text(encoding="utf-8"))
            self.assertEqual((row["schema"], row["proto"], row["pid"], row["entry"]), (1, 1, proc.pid, "zusage.py"))
            self.assertRegex(row["nonce"], r"^[0-9a-f]{16}$")
            self.assertEqual(sorted(row["files"]), ["token_pricing.py", "usage_stats.py", "zusage.py"], "按登记的闭包算加载摘要")
            import hashlib as _h
            for name, digest in row["files"].items():
                self.assertEqual(digest, _h.sha256((rt / name).read_bytes()).hexdigest(), "%s 的加载摘要等于磁盘字节" % name)
            self.assertEqual(row["pyc"]["zusage.py"], "missing")   # 夹具没预热字节码：如实报 missing
            self.assertEqual(row["python"]["version"], list(sys.version_info[:3]))
            self.assertFalse(row["perf"])
        finally:
            proc.stdin.close()   # 关标准输入即请求退出；退出后再收管道
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            for stream in (proc.stdout, proc.stderr):
                stream.close()
        code, out, err = run(["serve", "--perf"], b"", timeout=30)
        self.assertEqual((code, out), (0, b""))


class Hot3PythonEvidenceTests(Hot3Fixture):
    def test_python_evidence_is_strong_only_with_a_live_ready_record_matching_the_composition(self):
        """P02：常驻服务报出的加载摘要等于组合才算已验证；摘要对不上或进程不在只能算弱证据。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 17"))
        new_sha = hot3.bytes_digest(PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 17"))
        stale = PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 16")

        def ready(pid, digest):
            path = self.run / ".main-gen" / "py-ready"
            path.mkdir(parents=True, exist_ok=True)
            for old in path.glob("*.json"):
                old.unlink()
            if digest:
                (path / ("%d-feedbeefcafebabe.json" % pid)).write_text(json.dumps(
                    {"schema": 1, "proto": 1, "pid": pid, "nonce": "feedbeefcafebabe", "entry": "zusage.py", "files": {"zusage.py": digest}}), encoding="utf-8")
        # 新实例报出旧摘要（换新没换成）：弱证据，不能算已验证
        ready(4302, hot3.bytes_digest(stale))
        code, report, out = self.run_json(a, ["--reason", "py", "--wait", "0", "--files", "zusage.py"],
                                          pids=lambda: {4302})
        self.assertEqual(code, 3, out)
        self.assertIn(report["evidence"]["python"]["state"], ("WEAK", "UNVERIFIED"))
        # 新实例报出的摘要等于组合：强证据
        ready(4303, new_sha)
        code, report, out = self.run_json(a, ["--verify"])
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 18"))
        ready(4304, hot3.bytes_digest(PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 18")))
        code, report, out = self.run_json(a, ["--reason", "py2", "--wait", "0", "--files", "zusage.py"],
                                          pids=lambda: {4304})
        self.assertEqual(code, 0, out)   # 只有 Python 变了：强证据齐了就是已生效，Python 强证据之外没有别的通道
        self.assertEqual(report["evidence"]["python"]["state"], "VERIFIED", out)
        self.assertEqual(report["evidence"]["python"]["pid"], 4304)
        self.assertEqual(report["outcome"], "ACTIVE", out)

    def test_a_closure_dependency_alone_is_python_evidence_not_a_main_module(self):
        """P01：只改被常驻导入的 usage_stats.py（入口 mtime 不动）——走常驻 Python 的强证据（ready 记录里闭包各文件的
        加载摘要等于组合），不是去热主模块那里等一个不存在的加载摘要。隔离实例的真实部署循环里照出来的分类缺口。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        dep = b"USAGE = 2\n"
        _write(a, "usage_stats.py", dep)
        ready_dir = self.run / ".main-gen" / "py-ready"
        ready_dir.mkdir(parents=True, exist_ok=True)
        base_sha = hot3.bytes_digest(PY_BASE)

        def ready(pid, files):
            for old in ready_dir.glob("*.json"):
                old.unlink()
            (ready_dir / ("%d-feedbeefcafebabe.json" % pid)).write_text(json.dumps(
                {"schema": 1, "proto": 1, "pid": pid, "nonce": "feedbeefcafebabe", "entry": "zusage.py", "files": files}), encoding="utf-8")
        ready(4321, {"zusage.py": base_sha})   # 新实例起来前的旧记录：闭包里没有 usage_stats.py
        code, report, out = self.run_json(a, ["--reason", "dep", "--wait", "0", "--files", "usage_stats.py"], pids=lambda: {4321})
        self.assertEqual(code, 3, out)
        self.assertIn(report["evidence"]["python"]["state"], ("WEAK", "UNVERIFIED"), out)   # 记录里没有这次改的文件：不算已验证
        self.assertIsNone(report["evidence"].get("mainModules"), "没有把它当成热主模块")
        dep2 = b"USAGE = 3\n"
        _write(a, "usage_stats.py", dep2)
        ready(4322, {"zusage.py": base_sha, "usage_stats.py": hot3.bytes_digest(dep2)})   # 换新后的实例：记录里有这次改的文件
        code, report, out = self.run_json(a, ["--reason", "dep2", "--wait", "0", "--files", "usage_stats.py"], pids=lambda: {4321, 4322})
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
        self.assertEqual(report["evidence"]["python"]["state"], "VERIFIED", out)
        self.assertIn("usage_stats.py", report["evidence"]["python"]["files"], out)   # 证据点名的是记录里闭包各文件
        self.assertIsNone(report["evidence"].get("mainModules"))


class Hot3LinkedRecoveryTests(Hot3Fixture):
    """T04：渲染端成功而 Python 或业务域失败 ⇒ 同一事务的组联动恢复（全部按前镜像还原），外部副作用不重复。"""

    def _prepare(self, name="wt-t04"):
        self.adopt(self.repo)
        wt = self.wt(name)
        _write(wt, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 44"))
        _write(wt, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 44"))
        return wt

    def _renderer(self):
        """渲染端取证替身：页面里加载的摘要取运行目录此刻的 overlay.js（新字节落盘即算换到）。"""
        def evidence(node, port):
            return True, [{"url": "http://localhost:51773/index.html", "digest": hot3.disk_digest(self.run / "overlay.js"), "gen": 7}]
        return evidence

    def _py_state(self, reason, mode, age_ms=0):
        """常驻泵的状态记录（真泵在转折点写 py-state.json）：age_ms 让记录早于本次部署。"""
        gen = self.run / ".main-gen"
        gen.mkdir(exist_ok=True)
        (gen / "py-state.json").write_text(json.dumps(
            {"schema": 1, "at": int(time.time() * 1000) - age_ms, "reason": reason, "epoch": 4, "pid": None if mode == "oneshot" else 4310,
             "resident": mode != "oneshot", "mode": mode, "failures": 3 if mode == "oneshot" else 0, "candidateFails": 0,
             "error": "No module named usage_stats" if mode == "oneshot" else None}), encoding="utf-8")

    def _install_dropping_py_state(self, reason, mode):
        """zusage.py 一落盘，常驻泵就落下这条状态记录（新字节的在用实例连着早退）。"""
        real_install = deploy_hot.install_file

        def install(step, *args, **kwargs):
            out = real_install(step, *args, **kwargs)
            if step.get("name") == "zusage.py":
                self._py_state(reason, mode)
            return out
        return mock.patch.object(deploy_hot, "install_file", install)

    def test_t04_a_crashed_new_resident_recovers_the_whole_transaction(self):
        """渲染端已换到新字节，新字节的常驻服务却回退到了一次性查询：同一事务的文件全部还原，代次不动，重试是干净的新事务。"""
        wt = self._prepare()
        before = self.store()
        with self._install_dropping_py_state("fallback", "oneshot"):
            code, report, out = self.run_json(wt, ["--reason", "t04", "--request-id", "req-t04", "--files", "overlay.js", "zusage.py"],
                                              renderer=self._renderer(), pids=lambda: {4301})
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "ROLLED_BACK", out)
        self.assertEqual(report["evidence"]["renderer"]["state"], "VERIFIED", "渲染端确实换到了新字节")
        py = report["evidence"]["python"]
        self.assertEqual(py["state"], "FAILED", "明确失败，不是「待验证」")
        self.assertEqual(py["record"]["mode"], "oneshot")
        self.assertEqual(report["tx"]["linkedRecovery"], {"domains": [], "python": True})
        self.assertIn("联动恢复", report["message"])
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE, "Python 回到前镜像")
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.overlay, "渲染端也回到前镜像（不留在新／旧混搭）")
        after = self.store()
        self.assertEqual(after["generation"], before["generation"], "代次不动")
        self.assertEqual(after["composition"]["contentDigest"], before["composition"]["contentDigest"])
        self.assertEqual(after["pending"], [])
        self.assertEqual(len(after.get("trusted") or []), len(before.get("trusted") or []), "被否定的那代不进可信栈")
        tx = hot3.Store(self.run).read_tx(report["tx"]["txId"])
        self.assertEqual(tx["outcome"], "ROLLED_BACK")
        self.assertEqual(sorted(tx["compensation"]["restored"]), ["overlay.js", "zusage.py"])
        self.assertEqual(tx["compensation"]["problems"], [])
        records = [json.loads(p.read_text(encoding="utf-8")) for p in (self.run / ".main-gen" / "hot3" / "requests").glob("*.json")]
        self.assertFalse(any(isinstance(r, dict) and r.get("requestId") == "req-t04" and r.get("result") for r in records),
                         "回滚掉的尝试不进幂等表（只留声明：同一个 requestId 重试是一次干净的新事务）")
        # 重试（同一个 requestId）：这次新字节的常驻活下来了 → 干净的新事务，已生效
        self._py_state("resident", "resident")
        ready = self.run / ".main-gen" / "py-ready"
        ready.mkdir(parents=True, exist_ok=True)
        new_py = hot3.bytes_digest(PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 44"))
        (ready / "4311-feedbeefcafebabe.json").write_text(json.dumps(
            {"schema": 1, "proto": 1, "pid": 4311, "nonce": "feedbeefcafebabe", "entry": "zusage.py", "files": {"zusage.py": new_py}}), encoding="utf-8")
        code, report, out = self.run_json(wt, ["--reason", "t04", "--request-id", "req-t04", "--files", "overlay.js", "zusage.py"],
                                          renderer=self._renderer(), pids=lambda: {4311})
        self.assertEqual(code, 0, out)
        self.assertEqual(report["outcome"], "ACTIVE", out)
        self.assertFalse(report["replayed"])
        self.assertEqual(self.store()["generation"], before["generation"] + 1, "只前进一代：失败那次不计")
        self.assertIn(b"OMEGA = 44", (self.run / "zusage.py").read_bytes())
        self.assertEqual(hot3.Store(self.run).read_request(report["request"]["requestKey"])["txId"], report["tx"]["txId"])

    def test_t04_a_rejected_domain_recovers_the_renderer_too(self):
        """业务域被监督核拒绝：同一事务里的渲染端文件也回到前镜像，还原后的字节重新发布让监督核回旧代。"""
        self.adopt(self.repo)
        wt = self.wt("wt-t04-dom")
        _write(wt, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 45"))
        _write(wt, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 61"))
        before = self.store()
        self.sup.reject.add("git")
        code, report, out = self.run_json(wt, ["--reason", "t04-dom", "--files", "overlay.js", "domain-git.cjs"],
                                          renderer=self._renderer())
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "ROLLED_BACK", out)
        self.assertEqual(report["evidence"]["renderer"]["state"], "VERIFIED")
        self.assertEqual(report["evidence"]["domains"]["git"]["result"], "REJECTED")
        self.assertEqual(report["tx"]["linkedRecovery"], {"domains": ["git"], "python": False})
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.overlay)
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), DOMAIN_GIT)
        after = self.store()
        self.assertEqual(after["generation"], before["generation"])
        # 还原后的字节按「回滚」事务重新发布了一次（且只一次）：监督核回到旧代
        rb = [row for row in self.sup.published if row[2] and str(row[2]).startswith("rb-")]
        self.assertEqual(len(rb), 1, self.sup.published)
        self.assertEqual(rb[0][0], "git")
        self.assertEqual(self.sup.outcome["git"], (rb[0][2], "ACTIVE"), "监督核按回滚事务回到旧代（被拒那次没有激活）")
        self.assertEqual(self.sup.digest["git"][0], self.sup._digest(("domain-git.cjs",)), "在用摘要＝盘上的旧字节")
        self.assertEqual(self.sup.gen.get("git"), 1, "只激活了一次：没有重复换代")
        self.assertEqual(after["epochs"]["git"], before["epochs"].get("git", 0) + 2, "预留一次、回滚发布一次")

    def test_t04_only_a_record_from_this_deploy_counts(self):
        """更早的失败记录、以及不是失败的状态记录，都不能把这次部署判成失败。"""
        wt = self._prepare("wt-t04-old")
        self._py_state("fallback", "oneshot", age_ms=60000)   # 上一轮部署留下的失败记录
        code, report, out = self.run_json(wt, ["--reason", "t04-old", "--wait", "0", "--files", "zusage.py"], pids=lambda: {4302})
        self.assertNotEqual(report["outcome"], "ROLLED_BACK", out)
        self.assertIn(report["evidence"]["python"]["state"], ("WEAK", "UNVERIFIED"))
        self.assertIn(b"OMEGA = 44", (self.run / "zusage.py").read_bytes())
        # 本次部署之后落的「在用实例换人」记录：不是失败
        _write(wt, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 45"))
        with self._install_dropping_py_state("replaced", "resident"):
            code, report, out = self.run_json(wt, ["--reason", "t04-ok", "--wait", "0", "--files", "zusage.py"], pids=lambda: {4303})
        self.assertNotEqual(report["outcome"], "ROLLED_BACK", out)
        self.assertIn(b"OMEGA = 45", (self.run / "zusage.py").read_bytes())


    def test_t04_a_product_level_result_is_blocked_before_any_write(self):
        """整体封存的遗留 overlay.js 上做不了可验证的合并：组合阶段明确阻断、干跑如实报出，运行目录不动。"""
        legacy = self.overlay[:-12] + b"// hand edit\n"
        _write(self.run, "overlay.js", legacy)
        self.adopt(self.repo)
        self.assertIn("overlay.js", self.store()["baseline"]["sealed"])
        wt = self.wt("wt-t04-legacy")
        _write(wt, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 46"))
        code, report, out = self.run_json(wt, ["--reason", "legacy", "--dry-run"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "UNVERIFIABLE_PRODUCT", out)
        self.assertEqual(report["detail"]["file"], "overlay.js")
        self.assertIn("可信同步", report["advice"])
        self.assertIsNone(report["recovery"].get("willWrite") if isinstance(report.get("recovery"), dict) else None, "干跑不再预告「可成立」")
        code, report, out = self.run_json(wt, ["--reason", "legacy", "--files", "overlay.js"], renderer=self._renderer())
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "UNVERIFIABLE_PRODUCT", out)
        self.assertEqual((self.run / "overlay.js").read_bytes(), legacy, "运行目录没有被动过")
        self.assertEqual(self.store()["generation"], 0)
        self.assertFalse(list((self.run / ".main-gen" / "hot3" / "tx").glob("*.json")), "没开事务")
        # 别的文件照常可以发布（只有这个产物被挡）
        _write(wt, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 47"))
        code, report, out = self.run_json(wt, ["--reason", "py-only", "--wait", "0", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertIn(b"OMEGA = 47", (self.run / "zusage.py").read_bytes())


class Hot3CompensationLockTests(Hot3Fixture):
    """2026-12-24 真机踩到的一串：只把协议文件拷进一棵纯上游的树（runtime_lock.py 还是旧版）→ 发就绪清单这一步抛错 →
    补偿要按还原后的字节重新发布，却在调用方还拿着 runtime 同步锁时又去取同一把锁（不可重入）→ 等满 30 秒，以
    「另一个部署占着部署锁、这次没有写入任何文件」收场；文件其实写过又还原了，事务日志停在未决。"""

    def _renderer(self, flag=None):
        """渲染端取证替身：页面里加载的摘要取运行目录此刻的 overlay.js。flag 给了就在「盘上的 overlay.js 已经换掉之后」
        第一次被调用时置真——从这一刻起模拟「整包可信同步占着 plugin-runtime.lock」（写入阶段已过、补偿还没来）。
        按盘上字节判而不按「第一次被调用」判：动盘之前的渲染端快照是在取部署锁之前取的，那次调用时文件还没换。"""
        before = hot3.disk_digest(self.run / "overlay.js")

        def evidence(node, port):
            if flag is not None and hot3.disk_digest(self.run / "overlay.js") != before:
                flag["on"] = True
            return True, [{"url": "http://localhost:51773/index.html", "digest": hot3.disk_digest(self.run / "overlay.js"), "gen": 7}]
        return evidence

    def _publish_broken_on_activation(self, error):
        """发清单：激活那次（source=dev）抛 error；回滚的重新发布那次（source=rollback）照常交给监督核替身。"""
        real = self.sup.publish

        def publish(target_dir, group, files, **kwargs):
            if kwargs.get("source") == "dev":
                raise error
            return real(target_dir, group, files, **kwargs)
        return mock.patch.object(deploy_hot, "_publish_domain_ready", publish)

    def _rollback_publishes(self):
        return [row for row in self.sup.published if row[2] and str(row[2]).startswith("rb-")]

    def test_publish_step_failure_compensates_under_the_lock_already_held(self):
        """发清单时抛错：补偿就在已持有的同步锁下做完（还原＋按回滚事务重新发布），结局是「已回滚」并带上原始错误；
        不等锁、不留在未决、不说「没有写入任何文件」。"""
        self.adopt(self.repo)
        wt = self.wt("wt-pub-fail")
        _write(wt, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 48"))
        _write(wt, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 61"))
        before = self.store()
        started = time.perf_counter()
        with self._publish_broken_on_activation(TypeError("publish_domain_ready() got an unexpected keyword argument 'extra'")):
            code, report, out = self.run_json(wt, ["--reason", "pub-fail", "--files", "overlay.js", "domain-git.cjs"],
                                              renderer=self._renderer())
        self.assertLess(time.perf_counter() - started, 20, "补偿不该去等一把自己拿着的锁（等满 30 秒就是回归）：" + out)
        self.assertEqual((code, report["outcome"]), (1, "ROLLED_BACK"), out)
        self.assertIn("写入或发布阶段出错（TypeError: publish_domain_ready() got an unexpected keyword argument 'extra'）", report["message"])
        self.assertIn("已按前镜像回滚", report["message"])
        self.assertNotIn("没有写入任何文件", report["message"])
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.overlay)
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), DOMAIN_GIT)
        after = self.store()
        self.assertEqual(after["generation"], before["generation"])
        self.assertEqual(after["pending"], [], "补偿做完：事务不留在未决")
        tx = hot3.Store(self.run).read_tx(report["detail"]["tx"])
        self.assertEqual(tx["outcome"], "ROLLED_BACK")
        self.assertEqual(sorted(tx["compensation"]["restored"]), ["domain-git.cjs", "overlay.js"])
        self.assertEqual(tx["compensation"]["problems"], [])
        self.assertNotIn("incomplete", tx["compensation"])
        self.assertIn("ABORTING", [p["phase"] for p in tx["phases"]], "补偿开始就落日志")
        self.assertEqual([row[0] for row in self._rollback_publishes()], ["git"], "还原后的字节按回滚事务重新发布了一次")
        self.assertEqual(self.sup.gen.get("git"), 1, "监督核回到旧代，没有多换一代")

    def test_old_runtime_lock_is_refused_before_anything_is_written(self):
        """runtime_lock.py 还是旧版（发清单不接受 extra）：干跑与真跑都在动盘之前拦下，结局说清是工具与运行链不配。"""
        def old_publish(runtime, group, files, *, transaction_id=None, epoch=None, source="deploy"):
            raise AssertionError("不该走到发清单")
        self.adopt(self.repo)
        wt = self.wt("wt-old-lock")
        _write(wt, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 63"))
        with mock.patch.object(deploy_hot, "_publish_domain_ready", old_publish):
            code, report, out = self.run_json(wt, ["--reason", "old-lock", "--dry-run"])
            self.assertEqual((code, report["outcome"]), (1, "ABORTED"), out)
            self.assertIn("runtime_lock.publish_domain_ready 不接受 extra", report["message"])
            self.assertIn("没有写入任何文件", report["message"])
            code, report, out = self.run_json(wt, ["--reason", "old-lock"])
        self.assertEqual((code, report["outcome"]), (1, "ABORTED"), out)
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), DOMAIN_GIT)
        after = self.store()
        self.assertEqual(after["generation"], 0)
        self.assertEqual(after["pending"], [])
        self.assertFalse(list((self.run / ".main-gen" / "hot3" / "tx").glob("*.json")), "没开事务")

    def test_compensation_that_cannot_get_the_sync_lock_stays_recoverable(self):
        """联动恢复（复核阶段才补偿，调用方没拿同步锁）时整包可信同步正占着 plugin-runtime.lock：文件还原了、重新发布
        没做成——如实报「需恢复」并带上原因，事务留在未决；占用解除后 --recover 接管把它推完。"""
        self.adopt(self.repo)
        wt = self.wt("wt-lock-busy")
        _write(wt, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 49"))
        _write(wt, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 62"))
        before = self.store()
        self.sup.reject.add("git")
        busy = {"on": False}
        real_lock = hot3.file_lock

        def lock(path, *args, **kwargs):
            if busy["on"] and str(path).endswith("plugin-runtime.lock"):
                raise hot3.FileLockBusy(str(path))
            return real_lock(path, *args, **kwargs)
        with mock.patch.object(hot3, "file_lock", lock):
            code, report, out = self.run_json(wt, ["--reason", "lock-busy", "--files", "overlay.js", "domain-git.cjs"],
                                              renderer=self._renderer(busy))
        self.assertEqual((code, report["outcome"]), (1, "RECOVERY_REQUIRED"), out)
        self.assertIn("失败补偿没有做完：FileLockBusy", report["message"])
        self.assertNotIn("没有写入任何文件", report["message"])
        self.assertNotIn("已落盘", report["message"])
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.overlay, "还原本身做完了")
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), DOMAIN_GIT)
        self.assertEqual(self._rollback_publishes(), [], "重新发布确实没做成")
        after = self.store()
        self.assertEqual((after["generation"], len(after["pending"])), (before["generation"], 1), "代次不动，事务留在未决")
        tx = hot3.Store(self.run).read_tx(after["pending"][0])
        self.assertIsNone(tx["outcome"], "补偿没做完的事务不落终态：接管时接着做")
        self.assertIn("FileLockBusy", tx["compensation"]["incomplete"])
        self.assertEqual(sorted(tx["compensation"]["restored"]), ["domain-git.cjs", "overlay.js"])
        busy["on"] = False
        code, report, out = self.run_json(wt, ["--recover", "--dry-run"])
        self.assertEqual(report["recovery"]["txs"][0]["plan"], "compensate", out)
        code, report, out = self.run_json(wt, ["--recover"])
        self.assertEqual((code, report["outcome"]), (1, "ROLLED_BACK"), out)
        self.assertEqual(self.store()["pending"], [], "接管后推进到终态")
        self.assertEqual([row[0] for row in self._rollback_publishes()], ["git"], "接管后按还原的字节重新发布了一次")
        self.assertEqual(self.store()["generation"], before["generation"])
        # 通道畅通时同一场景一次做完（对照）：结局同样是已回滚，事务不留在未决
        _write(wt, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 64"))
        self.sup.reject.add("git")
        code, report, out = self.run_json(wt, ["--reason", "lock-free", "--files", "domain-git.cjs"], renderer=self._renderer())
        self.assertEqual((code, report["outcome"]), (1, "ROLLED_BACK"), out)
        self.assertEqual(self.store()["pending"], [])

    def test_a_file_overwritten_by_someone_else_mid_transaction_is_not_reported_as_rolled_back(self):
        """写盘阶段有文件没写成功 → 补偿；补偿时发现另一个文件已被别人改写（既不是前镜像也不是后镜像）：不盲写、
        现场保留，结局是「需恢复」并点名那个文件——不能报成「已按前镜像回滚」。"""
        self.adopt(self.repo)
        wt = self.wt("wt-foreign")
        _write(wt, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 50"))
        _write(wt, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 65"))
        foreign = b"// someone else wrote this\n" + DOMAIN_GIT
        real_install = deploy_hot.install_file

        def install(step, *args, **kwargs):
            if step.get("name") == "overlay.js":
                return "error", "注入的写盘失败"
            out = real_install(step, *args, **kwargs)
            _write(self.run, "domain-git.cjs", foreign)   # 我们写完之后，别的写方又盖了一层
            return out
        with mock.patch.object(deploy_hot, "install_file", install):
            code, report, out = self.run_json(wt, ["--reason", "foreign", "--files", "overlay.js", "domain-git.cjs"],
                                              renderer=self._renderer())
        self.assertEqual((code, report["outcome"]), (1, "RECOVERY_REQUIRED"), out)
        self.assertIn("有文件没有写成功，失败补偿没有做完：domain-git.cjs（盘上 " + hot3.bytes_digest(foreign)[:12], report["message"])
        self.assertNotIn("已按前镜像回滚", report["message"])
        self.assertNotIn("没有写入任何文件", report["message"])
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), foreign, "别人的字节原地保留")
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.overlay)
        after = self.store()
        self.assertEqual(len(after["pending"]), 1)
        tx = hot3.Store(self.run).read_tx(report["detail"]["tx"])
        self.assertEqual((tx["outcome"], [p["name"] for p in tx["compensation"]["problems"]]), ("RECOVERY_REQUIRED", ["domain-git.cjs"]))
        self.assertIn("--recover", report["message"])


class Hot3ReviewRegressionTests(Hot3Fixture):
    """两轮对抗审查（误报成功与数据丢失／资源泄漏）用探针实证过的缺陷，逐条钉住。"""

    def _both(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 7"))
        _write(a, "turn-stats.js", b"var TS = 7;\n")
        code, report, out = self.run_json(a, ["--reason", "both", "--wait", "0"])
        self.assertEqual(code, 3, out)
        return a

    def test_review_a_scoped_deploy_never_retires_contributions_outside_the_scope(self):
        a = self._both()
        generation = self.store()["generation"]
        # 点名 zusage.py 而它没改：整体不动——不把范围外的 turn-stats.js 退回基线
        code, report, out = self.run_json(a, ["--reason", "scoped", "--wait", "0", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["outcome"], "EQUIVALENT", out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 7;\n", "范围外的贡献原样保留")
        self.assertEqual(self.store()["generation"], generation, "没有东西要换：不建代")
        # 点名 zusage.py 且改了：zusage 换新，turn-stats 的贡献仍在修订里
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 8"))
        code, report, out = self.run_json(a, ["--reason", "scoped2", "--wait", "0", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertIn(b"OMEGA = 8", (self.run / "zusage.py").read_bytes())
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 7;\n")
        manifest = self.store()
        task_id = self.task_id(a)
        rev = hot3.Store(self.run).read_rev(task_id, manifest["tasks"][task_id]["rev"])
        self.assertEqual(sorted(rev["delta"]), ["turn-stats.js", "zusage.py"], "新修订带着范围外的旧条目")
        self.assertEqual(rev["scope"], ["turn-stats.js", "zusage.py"], "修订的范围＝这次点名的＋沿用的")
        # 不带 --files 的全量发布才是「按工作树现状重新评估」：把 turn-stats 还原后退栈
        _write(a, "turn-stats.js", TS_BASE)
        code, report, out = self.run_json(a, ["--reason", "full", "--wait", "0"])
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), TS_BASE, "全量发布：还原了的文件退栈")
        self.assertIn(b"OMEGA = 8", (self.run / "zusage.py").read_bytes())
        self.assertEqual(report["outcome"], "STAGED_OFFLINE", out)
        manifest = self.store()
        self.assertEqual(manifest["tasks"][self.task_id(a)]["state"], "active", "全量发布后任务仍在活动")
        self.assertNotIn("turn-stats.js", hot3.Store(self.run).read_rev(self.task_id(a), manifest["tasks"][self.task_id(a)]["rev"])["delta"],
                         "还原了的文件从修订里退掉")

    def test_review_a_deleting_a_baseline_file_stays_deleted_and_is_not_mistaken_for_external_bytes(self):
        a = self._both()
        b = self.wt("wt-b")
        r1 = self.store()["tasks"][self.task_id(a)]["rev"]
        before = (self.run / "zusage.py").read_bytes()      # 删除前那一版：任务 A 自己改过的字节，不是基线
        self.assertIn(b"OMEGA = 7", before)
        (a / "zusage.py").unlink()                       # 任务删除基线里的热文件
        code, report, out = self.run_json(a, ["--reason", "drop", "--wait", "0"])
        self.assertEqual(code, 3, out)
        self.assertTrue(self.store()["composition"]["files"]["zusage.py"].get("deleted"), "组合里它是被删除的")
        self.assertEqual((self.run / "zusage.py").read_bytes(), before, "基线文件不由协议删盘：删除前是哪一版就留哪一版")
        self.assertEqual(self.store().get("kept"), {"zusage.py": hot3.bytes_digest(before)}, "留下的那一版记进权威清单")
        # 别的任务照常发布（协议自己留的字节不是「外部写入」）；--verify 不报漂移
        _write(b, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 61"))
        code, report, out = self.run_json(b, ["--reason", "b", "--wait", "0", "--files", "domain-git.cjs"])
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
        code, report, out = self.run_json(b, ["--verify"])
        self.assertIn(report["outcome"], ("PASS", "UNVERIFIED"), out)
        self.assertEqual(report["recovery"]["drift"], [], out)
        # 点名范围发布不把删除撤销
        _write(a, "turn-stats.js", b"var TS = 11;\n")
        code, report, out = self.run_json(a, ["--reason", "a-ts", "--wait", "0", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        self.assertTrue(self.store()["composition"]["files"]["zusage.py"].get("deleted"))
        # --accept-drift 点到它不再 CORRUPT
        code, report, out = self.run_json(b, ["--reason", "take", "--wait", "0", "--accept-drift", "zusage.py", "--files", "domain-git.cjs"])
        self.assertNotEqual(report["outcome"], "CORRUPT", out)
        # 留盘之后又被别的写方改了：只认记下的那一版与基线，其余照旧受保护
        (self.run / "zusage.py").write_bytes(PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 999"))
        code, report, out = self.run_json(a, ["--reason", "foreign", "--wait", "0", "--files", "turn-stats.js"])
        self.assertEqual((code, report["outcome"]), (1, "EXTERNAL_WRITE"), out)
        self.assertEqual([d["name"] for d in report["detail"]["drift"]], ["zusage.py"], out)
        # 明确回滚这次删除：文件回到组合里，留盘表出表
        (self.run / "zusage.py").write_bytes(before)
        code, report, out = self.run_json(a, ["--rollback", "--to", r1, "--reason", "undelete", "--wait", "0"])
        self.assertEqual(code, 3, out)
        manifest = self.store()
        self.assertFalse(manifest["composition"]["files"]["zusage.py"].get("deleted"))
        self.assertNotIn("kept", manifest, out)
        self.assertIn(b"OMEGA = 7", (self.run / "zusage.py").read_bytes())
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["recovery"]["drift"], [], out)

    def test_review_a_suspend_and_undo_last_can_send_a_product_back_to_the_baseline(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 91"))

        def live(node, port):   # 渲染端如实报「页面里加载的就是盘上这份」
            return True, [{"url": "p1", "gen": 1, "digest": hot3.bytes_digest((self.run / "overlay.js").read_bytes())}]
        code, report, out = self.run_json(a, ["--reason", "ov", "--files", "overlay.js"], renderer=live)
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
        self.assertIn(b"var B = 91", (self.run / "overlay.js").read_bytes())
        # 落盘到生效的毫秒数（取证第一次看到强证据的时刻 − 写入完成）：真机前台延迟靠它在每次部署时自动留数
        within = report["evidence"]["renderer"]["withinMs"]
        self.assertIsInstance(within, int)
        self.assertGreaterEqual(within, 0)
        self.assertLess(within, 60000, out)
        # 唯一的贡献者被停用：产物回到基线字节——补验后写得进去
        code, report, out = self.run_json(a, ["--suspend", "--reason", "off", "--wait", "0"], renderer=live)
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)   # 不是 ROLLED_BACK
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.overlay, "回到基线构建")
        code, report, out = self.run_json(a, ["--resume", "--reason", "on", "--wait", "0"], renderer=live)
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
        self.assertIn(b"var B = 91", (self.run / "overlay.js").read_bytes())
        code, report, out = self.run_json(a, ["--undo-last", "--reason", "back", "--wait", "0"], renderer=live)
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)   # 不是 ROLLED_BACK
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.overlay)
        manifest = self.store()
        task_id = self.task_id(a)
        self.assertEqual(manifest["tasks"][task_id]["state"], "suspended", "紧急回退把它之后的贡献停用（修订留着，--resume 可回来）")
        self.assertNotIn(task_id, manifest["composition"]["tasks"])
        code, report, out = self.run_json(a, ["--verify"])
        self.assertIn(report["outcome"], ("PASS", "UNVERIFIED"), out)
        self.assertEqual(report["recovery"]["drift"], [], out)

    def test_review_a_verify_passes_with_exit_code_zero(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 61"))
        code, report, out = self.run_json(a, ["--reason", "dom", "--files", "domain-git.cjs"])
        self.assertEqual(code, 0, out)
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "PASS", out)
        self.assertEqual(code, 0, "PASS 属 ok：退出码 0")
        self.assertEqual(report["kind"], "ok")

    def test_review_d_a_verified_product_is_written_without_a_second_syntax_process(self):
        """B01：组合时已完整验证过的产物（验证账里有记录），写盘前只做「临时文件回读 == 要部署的字节」的比对，不再起一次
        node --check（overlay.js 一次 60–80ms，正落在渲染端「落盘 → 生效」的关键路径上，隔离实例直测）；非产物文件照旧检查。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 93"))
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 3"))
        checked = []

        def counting(path, name, node="node"):
            checked.append(name)
            return True, ""
        code, report, out = self.run_json(a, ["--reason", "fast", "--wait", "0"], check=counting)
        self.assertEqual([w["name"] for w in report["tx"]["writes"] if w["state"] == "ok"], ["overlay.js", "zusage.py"], out)
        self.assertIn("zusage.py", checked, "非产物文件照旧做写盘前语法检查")
        self.assertNotIn("overlay.js", checked, "验证账里有记录的产物：字节比对代替语法子进程")

    def test_review_d_a_corrupted_temp_copy_of_a_verified_product_is_refused(self):
        """字节比对不是放水：临时文件写好之后被写坏（模拟写盘中途损坏），回读与要部署的字节不一致就拒写，运行目录保持上一代。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 94"))
        before = (self.run / "overlay.js").read_bytes()
        original = hot3.Coordinator._write_check
        spoiled = []

        def sabotaged(co, step):
            inner = original(co, step)

            def check(path, name):
                if name == "overlay.js" and not spoiled:
                    spoiled.append(str(path))
                    Path(path).write_bytes(step["work"][:-8] + b"broken}")
                return inner(path, name)
            return check
        with mock.patch.object(hot3.Coordinator, "_write_check", sabotaged):
            code, report, out = self.run_json(a, ["--reason", "bad", "--wait", "0"])
        self.assertEqual(len(spoiled), 1, out)
        self.assertEqual(report["outcome"], "ROLLED_BACK", out)
        self.assertIn("overlay.js（syntax）：临时文件回读与要部署的字节不一致，没有覆盖", out)
        logs = sorted((self.run / ".main-gen" / "hot3" / "tx").glob("*.json"), key=lambda p: p.stat().st_mtime_ns)
        write = next(w for w in json.loads(logs[-1].read_text(encoding="utf-8"))["writes"] if w["name"] == "overlay.js")
        self.assertEqual(write["state"], "syntax", "事务日志里记下拒写的原因")
        self.assertEqual((self.run / "overlay.js").read_bytes(), before, "运行目录保持上一代")

    def test_review_d_the_renderer_latency_is_recorded_by_the_new_generation_when_it_reports_one(self):
        """B01：渲染端新代把自己建成的时刻记在页面里（取证行带 bootedAt）——有它，withinMs 是「动盘 → 新代建成」的直测值
        （recorded）；旧浮层没有这个时刻、或者它早于动盘（时钟被调过／陈旧记录），只能给取证上界（observed）。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")

        def probe(booted):
            def live(node, port):
                row = {"url": "p1", "gen": 2, "digest": hot3.bytes_digest((self.run / "overlay.js").read_bytes())}
                if booted:
                    row["bootedAt"] = booted()   # 取证这一刻才有「新代建成时刻」：一定在动盘之后
                return True, [row]
            return live
        for index, (value, basis, tag) in enumerate(((None, "observed", "旧浮层没有建成时刻"),
                                                     (lambda: 1, "observed", "建成时刻早于动盘：不算直测值"),
                                                     (lambda: int(time.time() * 1000), "recorded", "新代记下建成时刻"))):
            _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", ("var B = %d;" % (97 + index)).encode()))
            code, report, out = self.run_json(a, ["--reason", "lat", "--wait", "0", "--files", "overlay.js"], renderer=probe(value))
            row = report["evidence"]["renderer"]
            self.assertEqual((code, row["state"]), (0, "VERIFIED"), tag + out)
            self.assertEqual(row["withinMsBasis"], basis, tag)
            self.assertIsInstance(row["withinMs"], int, tag)
        tx = json.loads((self.run / ".main-gen" / "hot3" / "tx" / (report["tx"]["txId"] + ".json")).read_text(encoding="utf-8"))
        self.assertGreaterEqual(row["withinMs"], 0, out)
        self.assertLess(row["withinMs"], 60000, out)
        self.assertLessEqual(row["withinMs"], int((time.time() - tx["activatedAt"]) * 1000), "直测值不会晚于此刻")
        self.assertIn("，动盘后 %dms 生效" % row["withinMs"], out)

    def test_review_d_activation_latency_prefers_a_timestamp_the_channel_recorded(self):
        tx = {"activatedAt": 1000.5}
        with mock.patch.object(hot3.time, "time", return_value=1001.2):
            self.assertEqual(hot3._activation_latency(tx, 1000900), (400, "recorded"))   # 通道记的生效时刻 − 动盘时刻
            self.assertEqual(hot3._activation_latency(tx, 1000400), (700, "observed"))   # 早于动盘
            self.assertEqual(hot3._activation_latency(tx, 1002000), (700, "observed"))   # 晚于取证已经看到的时刻
            self.assertEqual(hot3._activation_latency(tx, None), (700, "observed"))      # 没有记录
            self.assertEqual(hot3._activation_latency(tx, "1000900"), (700, "observed"))  # 形状不对
        self.assertEqual(hot3._activation_latency({}, 1000900), (None, "observed"))
        self.assertEqual(hot3._recorded_seconds(1797998519.054692), 1797998519055)
        self.assertIsNone(hot3._recorded_seconds(True))
        self.assertIsNone(hot3._recorded_seconds("1797998519"))
        self.assertEqual(hot3._latency_note({"withinMs": 400, "withinMsBasis": "recorded"}), "，动盘后 400ms 生效")
        self.assertEqual(hot3._latency_note({"withinMs": 700, "withinMsBasis": "observed"}), "，动盘 700ms 后取证看到已生效（上界）")
        self.assertEqual(hot3._latency_note({"withinMs": None}), "")
        self.assertEqual(hot3._latency_note({}), "")

    def test_review_a_verify_checks_every_record_not_only_the_active_revision(self):
        a = self._both()
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 8", b"OMEGA = 9"))
        self.run_json(a, ["--reason", "v2", "--wait", "0"])
        store = hot3.Store(self.run)
        manifest = store.load()
        task_id = self.task_id(a)
        previous = store.read_rev(task_id, manifest["tasks"][task_id]["previous"])
        orphan = store.object_path(previous["delta"]["zusage.py"]["new"])   # 只被「上一个修订」引用的对象
        self.assertTrue(orphan.exists())
        orphan.unlink()
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "CORRUPT", "回滚链上的对象丢了不能还报 PASS")
        self.assertEqual(report["recovery"]["problems"], [{"kind": "MISSING_OBJECT", "sha": previous["delta"]["zusage.py"]["new"]}])

    def test_review_a_the_same_new_action_in_two_different_shards_is_a_conflict(self):
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "src/overlay/03-a.js", b'if (req.action === "dup-act") { a(); }\n')
        code, report, out = self.run_json(a, ["--reason", "a", "--files", "overlay.js"])
        self.assertEqual(code, 3, out)
        _write(b, "src/overlay/04-b.js", b'if (req.action === "dup-act") { b(); }\n')
        code, report, out = self.run_json(b, ["--reason", "b", "--files", "overlay.js"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "CONFLICT", out)
        self.assertEqual(sorted({c["kind"] for c in report["detail"]["conflicts"]}), ["IPC_DUPLICATE"], out)
        self.assertEqual(report["detail"]["conflicts"][0]["unit"], "dup-act")

    def test_review_a_a_receipt_that_names_another_transaction_is_not_ours(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 61"))
        self.sup.stall.add("git")
        code, report, out = self.run_json(a, ["--reason", "a", "--wait", "0", "--files", "domain-git.cjs"])
        self.assertEqual(code, 3, out)
        self.assertEqual(report["outcome"], "UNVERIFIED", out)
        manifest = self.store()
        tx_id = manifest["head"]
        receipts = self.run / ".main-gen" / "receipts"
        receipts.mkdir(parents=True, exist_ok=True)
        # 别人事务的回执被放到了我们的事务号下（文件名对、内容的事务号不对）：不认
        (receipts / (tx_id + ".json")).write_text(json.dumps(
            {"schema": 1, "transactionId": "tx-" + "f" * 24, "group": "git", "state": "ACTIVE", "generation": 9, "epoch": 9}), encoding="utf-8")
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "UNVERIFIED", "事务号对不上的回执不算我们的")
        # 事务号对得上的回执才算
        (receipts / (tx_id + ".json")).write_text(json.dumps(
            {"schema": 1, "transactionId": tx_id, "group": "git", "state": "ACTIVE", "generation": 2, "epoch": 2}), encoding="utf-8")
        co = coordinator(self.run, tool_dir=a, evidence=lambda n, p: (False, "x"), pids=lambda: None, alive=lambda pid: True, wait=0)
        self.assertEqual(co._receipt(tx_id)["state"], "ACTIVE")

    def test_review_a_a_file_rewritten_underneath_at_replace_time_is_named_in_the_rollback(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 21"))
        _write(a, "turn-stats.js", b"var TS = 21;\n")
        real_install = deploy_hot.install_file

        def install(step, *args, **kwargs):
            if step["name"] == "turn-stats.js":   # 替换之后、回读之前被第三方改写：install_file 按现场判定保留现场
                (self.run / "turn-stats.js").write_bytes(b"var TS = 999; // written by someone else\n")
                return "rollback_conflict", "run file changed underneath"
            return real_install(step, *args, **kwargs)
        with mock.patch.object(deploy_hot, "install_file", install):
            code, report, out = self.run_json(a, ["--reason", "race", "--wait", "0"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "ROLLED_BACK", out)
        self.assertIn("turn-stats.js 在替换后被外部改写，现场保留", report["message"], out)
        self.assertIn(b"var TS = 999", (self.run / "turn-stats.js").read_bytes(), "不盲写别人的字节")
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE, "同一事务里别的文件按前镜像还原")

    def test_review_b_terminal_tx_logs_are_bounded_by_gc(self):
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        for i in range(hot3.TX_KEEP + 5):
            store.write_tx({"schema": hot3.SCHEMA, "txId": "tx-%024x" % i, "outcome": "COMMITTED",
                            "phases": [{"phase": "COMMITTED", "at": 1000.0 + i}], "writes": [], "ready": []})
        total = hot3.TX_KEEP + 5
        self.assertEqual(len(list((self.run / ".main-gen" / "hot3" / "tx").glob("*.json"))), total)
        code, report, out = self.run_json(self.repo, ["--gc", "--gc-apply"])
        self.assertEqual(code, 0, out)
        self.assertEqual(len(report["recovery"]["prunedTxLogs"]), 5, out)
        left = sorted(p.name for p in (self.run / ".main-gen" / "hot3" / "tx").glob("*.json"))
        self.assertEqual(len(left), hot3.TX_KEEP)
        self.assertNotIn("tx-%024x.json" % 0, left, "最旧的先走")
        self.assertIn("tx-%024x.json" % (total - 1), left, "最新的留下")

    def test_review_c_every_install_state_that_is_not_ok_ends_in_a_bounded_rollback(self):
        """T05：install_file 的每一种非 ok 结局都收得有界——同事务里先写成功的文件按前镜像还原、代次不动、不留未决；
        写盘前就失败的那些运行文件一字节没动；写后回读不一致且恢复不了的那种保留现场、点名，下次部署按外部写入拦下。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "turn-stats.js", b"var TS = 5;\n")
        code, report, out = self.run_json(a, ["--reason", "base", "--wait", "0", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        stable = (self.run / "turn-stats.js").read_bytes()
        z0 = (self.run / "zusage.py").read_bytes()
        gen = self.store()["generation"]
        real_install = deploy_hot.install_file
        before_write = [("locked", "运行文件被占用，替换被拒，没有覆盖"), ("unverified", "本进程没有验过这份字节"),
                        ("readonly", "运行文件是只读的"), ("syntax", "SyntaxError: bad"), ("race", "运行文件在备份期间被别处改写"),
                        ("error", "备份创建失败"), ("rolled_back", "写后回读不一致；rolled_back：运行文件已是先前的原字节")]
        for i, (state, detail) in enumerate(before_write):
            _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = %d" % (60 + i)))
            _write(a, "turn-stats.js", b"var TS = %d;\n" % (60 + i))

            def fail_zusage(step, *args, _state=state, _detail=detail, **kw):   # turn-stats.js 先写成功；zusage.py 没写成
                if step["name"] == "zusage.py":
                    return _state, _detail
                return real_install(step, *args, **kw)
            with mock.patch.object(deploy_hot, "install_file", fail_zusage):
                code, report, out = self.run_json(a, ["--reason", "t05-%s" % state, "--wait", "0", "--files", "zusage.py", "turn-stats.js"])
            self.assertEqual((code, report["outcome"]), (1, "ROLLED_BACK"), state + "：" + out)
            self.assertEqual((self.run / "zusage.py").read_bytes(), z0, state + "：没写成功的运行文件还是原字节")
            self.assertEqual((self.run / "turn-stats.js").read_bytes(), stable, state + "：同事务里先写成功的按前镜像还原")
            manifest = self.store()
            self.assertEqual((manifest["generation"], manifest["pending"]), (gen, []), state)
            rows = [w for w in report["detail"]["writes"] if w["name"] == "zusage.py"]
            self.assertEqual([w["state"] for w in rows], [state], out)
            self.assertIn(state, report["message"], "结局里点名是哪种失败")
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["recovery"]["drift"], [], out)
        # 写后回读不一致且回滚失败（rollback_failed）：现场是谁的字节不知道——保留、不盲写
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 70"))
        _write(a, "turn-stats.js", b"var TS = 70;\n")
        foreign = b"OMEGA = ???  # nobody knows who wrote this\n"

        def verify_failed(step, *args, **kw):
            if step["name"] == "zusage.py":
                (self.run / "zusage.py").write_bytes(foreign)
                return "verify", "写后回读与要部署的字节不一致；rollback_failed：回读现场失败"
            return real_install(step, *args, **kw)
        with mock.patch.object(deploy_hot, "install_file", verify_failed):
            code, report, out = self.run_json(a, ["--reason", "t05-verify", "--wait", "0", "--files", "zusage.py", "turn-stats.js"])
        self.assertEqual((code, report["outcome"]), (1, "ROLLED_BACK"), out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), stable, "同事务里先写成功的照旧还原")
        self.assertEqual((self.run / "zusage.py").read_bytes(), foreign, "现场保留：不拿不确定的前镜像盲写")
        self.assertIn("zusage.py 在替换后被外部改写，现场保留", report["message"], out)
        self.assertEqual(report["detail"]["keptForeign"], ["zusage.py"], out)
        manifest = self.store()
        self.assertEqual((manifest["generation"], manifest["pending"]), (gen, []))
        # 谁下一次部署都会撞上它：按外部写入点名、一个文件都不写
        _write(a, "turn-stats.js", b"var TS = 71;\n")
        code, report, out = self.run_json(a, ["--reason", "after", "--wait", "0", "--files", "turn-stats.js"])
        self.assertEqual((code, report["outcome"]), (1, "EXTERNAL_WRITE"), out)
        self.assertEqual([d["name"] for d in report["detail"]["drift"]], ["zusage.py"], out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), stable)
        # 人工把现场核对完、还原成活动组合的字节：照常发布
        (self.run / "zusage.py").write_bytes(z0)
        code, report, out = self.run_json(a, ["--reason", "repaired", "--wait", "0", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 71;\n")

    def test_review_a_cleanup_flags_still_work_alongside_a_protocol_action(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 31"))
        (self.run / ".pre-old-20200101-000000-zusage.py").write_bytes(b"ancient\n")
        os.utime(self.run / ".pre-old-20200101-000000-zusage.py", (1577836800, 1577836800))
        code, report, out = self.run_json(a, ["--reason", "with-prune", "--wait", "0", "--files", "zusage.py", "--prune-backups", "--drop-stale-origins"])
        self.assertEqual(code, 3, out)
        self.assertEqual(report["outcome"], "STAGED_OFFLINE", out)
        self.assertIn("prunedBackups", report["cleanup"], out)
        self.assertIsInstance(report["cleanup"]["droppedOrigins"], list, out)

    def test_review_a_a_crash_between_the_terminal_state_and_the_manifest_is_completed_on_recovery(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(self.run, ".main-gen/evidence.json", json.dumps({
            "schema": 1, "abi": 1, "runtimeInstanceId": "inst-sub", "identity": {"pid": os.getpid(), "startedAt": 1},
            "state": "ACTIVE", "groups": {}}).encode("utf-8"))
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 41"))
        code, out = self.cli(a, "--reason", "crash", "--files", "zusage.py", fault={"commit:between": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        store = hot3.Store(self.run)
        manifest = store.load()
        self.assertEqual(len(manifest["pending"]), 1, "事务还挂在未决表里")
        self.assertEqual(store.read_tx(manifest["pending"][0])["outcome"], "COMMITTED", "事务日志已是终态")
        code, report, out = self.run_json(self.repo, ["--recover"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["outcome"], "ACTIVE", out)
        after = store.load()
        self.assertEqual(after["pending"], [])
        self.assertEqual(after["generation"], 1, "权威清单补上了那次切换")
        self.assertEqual(after["head"], manifest["pending"][0])
        self.assertEqual(after["recovered"][-1]["tx"], after["head"])
        code, report, out = self.run_json(self.repo, ["--verify"])
        self.assertIn(report["outcome"], ("PASS", "UNVERIFIED"), out)
        # save 失败（盘满）同一条路：报失败，不假成功；随后 recover 补上
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 42"))
        real_save = hot3.Store.save
        fired = {"n": 0}

        def save_then_fail(self_store, manifest):
            if not fired["n"] and manifest.get("head") and not manifest["pending"]:
                fired["n"] += 1
                raise OSError(errno.ENOSPC, "disk full (injected)")
            return real_save(self_store, manifest)
        with mock.patch.object(hot3.Store, "save", save_then_fail):
            code, report, out = self.run_json(a, ["--reason", "full-disk", "--wait", "0", "--files", "zusage.py"])
        self.assertEqual(fired["n"], 1)
        self.assertEqual((code, report["outcome"]), (1, "RECOVERY_REQUIRED"), out)   # 不是笼统的 ABORTED，也不假报成功
        self.assertIn("--recover", report["message"], out)
        # 事务日志已是 COMMITTED、权威清单还停在预留态：事务挂在未决表里等人补，不假装回滚（盘上已是新字节）
        stuck = store.load()
        self.assertEqual((stuck["generation"], len(stuck["pending"])), (1, 1))
        self.assertEqual(store.read_tx(stuck["pending"][0])["outcome"], "COMMITTED")
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 42"))
        code, report, out = self.run_json(self.repo, ["--verify"])
        self.assertEqual(report["outcome"], "RECOVERY_REQUIRED", out)
        code, report, out = self.run_json(self.repo, ["--recover"])
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
        self.assertEqual(store.load()["generation"], 2, "补上了第二次切换")
        self.assertEqual(store.load()["pending"], [])
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 42"))


class Hot3ProcessContentionTests(Hot3Fixture):
    """两个真实的部署进程同时起步抢同一把部署锁：后到者等锁、按新基线重算，两边贡献都在。"""

    def test_two_real_deploy_processes_racing_the_lock_both_land(self):
        self.adopt(self.repo)
        _write(self.run, ".main-gen/evidence.json", json.dumps({
            "schema": 1, "abi": 1, "runtimeInstanceId": "inst-sub", "identity": {"pid": os.getpid(), "startedAt": 1},
            "state": "ACTIVE", "groups": {}}).encode("utf-8"))
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "turn-stats.js", b"var TS = 51;\n")                 # 先到者动的是渲染端文件：取证要等满窗口（摘要永远对不上）
        _write(b, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 52"))
        go = self.base / "go"   # 起跑屏障：两个进程都起来后才放行
        script = self.base / "race.py"
        script.write_text(
            "import sys, time, pathlib\n"
            "from unittest import mock\n"
            "go = pathlib.Path(sys.argv[1])\n"
            "run, files, reason, tree, repo, wait, delay, node = sys.argv[2:10]\n"
            "while not go.exists():\n"           # 忙等屏障（两个进程都已启动）
            "    time.sleep(0.002)\n"
            "time.sleep(float(delay))\n"          # 后到者晚这么久才去抢锁：此刻先到者的事务必然在途
            "t0 = time.time()\n"
            "sys.path.insert(0, repo)\n"
            "from tests.helpers.py_test_support import load_module\n"
            "dh = load_module('racer', pathlib.Path(tree) / 'scripts' / 'deploy_hot.py')\n"
            "with mock.patch.object(dh, 'ROOT', pathlib.Path(tree)):\n"   # 工具根＝这棵临时任务树（与夹具的 main() 同一纪律）
            "    code = dh.main(['--runtime', run, '--wait', wait, *(['--node', node] if node else []),\n"
            "                    '--reason', reason, '--files', files], run_dir=pathlib.Path(run),\n"
            "                    check=lambda p, n, node='node': (True, ''),\n"
            "                    evidence=lambda n, p: (True, [{'url': 'p1', 'gen': 1, 'digest': '0' * 64}]), pids=lambda: None)\n"
            "print('span %.3f %.3f' % (t0, time.time()), flush=True)\n"
            "sys.exit(code)\n", encoding="utf-8")
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        # 先到的取证窗 1 秒（这段时间它的事务必然在途）、后到的 10 秒：后到者进锁时撞上先到的在途事务，
        # 放掉锁在锁外等它到终态，再按新基线重算——不是被 PENDING_TX 挡在门外
        procs = [subprocess.Popen([sys.executable, "-B", str(script), str(go), str(self.run), files, reason, tree, str(ROOT), wait, delay,
                                   NODE or ""],
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, creationflags=deploy_hot._NO_WINDOW)
                 for files, reason, tree, wait, delay in (("turn-stats.js", "race-a", a, "1", "0"), ("zusage.py", "race-b", b, "10", "0.6"))]
        try:
            time.sleep(0.6)   # 两个解释器都过了启动
            go.write_text("go", encoding="utf-8")
            outs = [proc.communicate(timeout=120)[0].decode("utf-8", "replace") for proc in procs]
        finally:
            for proc in procs:
                if proc.poll() is None:
                    proc.kill()
                    proc.communicate()
        self.assertEqual([p.returncode for p in procs], [3, 3], outs)
        self.assertNotIn("PENDING_TX", outs[1], "后到者等到了先到者，没有被挡在门外")
        self.assertIn(b"var TS = 51", (self.run / "turn-stats.js").read_bytes(), outs[0])
        self.assertIn(b"OMEGA = 52", (self.run / "zusage.py").read_bytes(), outs[1])
        spans = [[float(v) for v in line.split()[1:]] for out in outs for line in out.splitlines() if line.startswith("span ")]
        (a_start, a_done), (b_start, b_done) = spans
        self.assertLess(b_start, a_done - 0.2, "后到者起步时先到者的事务还在途（先到者 %.3f→%.3f，后到者 %.3f→%.3f）" % (a_start, a_done, b_start, b_done))
        self.assertGreaterEqual(b_done, a_done - 0.05, "后到者是在先到者到终态之后才提交的：它等了")
        self.assertLess(b_done - b_start, 5, "先到者到终态后就放行，没有等满自己的窗口")
        manifest = self.store()
        self.assertEqual(manifest["generation"], 2, "两次发布各建一代")
        self.assertEqual(manifest["pending"], [])
        self.assertEqual(len(manifest["tasks"]), 2)
        code, report, out = self.run_json(self.repo, ["--verify"])
        self.assertIn(report["outcome"], ("PASS", "UNVERIFIED"), out)


class Hot3ContractTests(Hot3Fixture):
    """T09：IPC 名冲突、ABI 不兼容、资源独占冲突——即使文本合并成功也拒绝候选。"""

    SUPERVISOR = b'"use strict";\nconst ABI = 1;\n'

    def _both_add_the_same_action(self):
        self.adopt(self.repo)
        self.a, self.b = self.wt("wt-ipc-a"), self.wt("wt-ipc-b")
        hook = b'api: { cap: 60, act(r) { if (r.action === "brand-new") return 1; } }'
        _write(self.a, "domain-git.cjs", DOMAIN_GIT.replace(b"api: { cap: 60 }", hook))
        _write(self.b, "domain-settings.cjs", DOMAIN_SETTINGS.replace(b"api: {}", b'api: { act(r) { if (r.action === "brand-new") return 2; } }'))

    def test_t09_the_same_new_action_from_two_tasks_is_rejected_even_though_the_text_merges(self):
        self._both_add_the_same_action()
        code, report, out = self.run_json(self.a, ["--reason", "ipc-a", "--files", "domain-git.cjs"])
        self.assertEqual(code, 0, out)
        # B 在另一个域文件里引入同一个动作名：两个文件各自合得干干净净，合起来却有两个分支抢同一个动作
        code, report, out = self.run_json(self.b, ["--reason", "ipc-b", "--files", "domain-settings.cjs"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "CONFLICT", out)
        self.assertEqual(sorted({c["kind"] for c in report["detail"]["conflicts"]}), ["IPC_DUPLICATE"], out)
        row = report["detail"]["conflicts"][0]
        self.assertEqual(row["unit"], "brand-new")
        self.assertEqual(sorted(row["members"]), sorted([self.task_id(self.a), self.task_id(self.b)]), "冲突双方都点名")
        self.assertEqual((self.run / "domain-settings.cjs").read_bytes(), DOMAIN_SETTINGS, "被拒的一方没有落盘")
        self.assertIn(b"brand-new", (self.run / "domain-git.cjs").read_bytes(), "先到的一方照常生效")
        self.assertIn("brand-new", out)
        self.assertIn("静态契约冲突", report["advice"], "给的是这类冲突专属的建议，不是泛泛的「先合并」")
        code, report, out = self.run_json(self.b, ["--reason", "ipc-b", "--dry-run"])
        self.assertEqual(report["outcome"], "CONFLICT", out)
        # B 换一个只有自己在用的动作名：不冲突
        _write(self.b, "domain-settings.cjs", DOMAIN_SETTINGS.replace(b"api: {}", b'api: { act(r) { if (r.action === "another") return 2; } }'))
        code, report, out = self.run_json(self.b, ["--reason", "ipc-b2", "--files", "domain-settings.cjs"])
        self.assertEqual(code, 0, out)
        self.assertIn(b"another", (self.run / "domain-settings.cjs").read_bytes())
        # 再把撞名的动作加回来：还是拒
        _write(self.b, "domain-settings.cjs", DOMAIN_SETTINGS.replace(
            b"api: {}", b'api: { act(r) { if (r.action === "brand-new") return 2; if (r.action === "another") return 3; } }'))
        code, report, out = self.run_json(self.b, ["--reason", "ipc-b3", "--files", "domain-settings.cjs"])
        self.assertEqual(report["outcome"], "CONFLICT", out)
        self.assertEqual((self.run / "domain-settings.cjs").read_bytes(), DOMAIN_SETTINGS.replace(
            b"api: {}", b'api: { act(r) { if (r.action === "another") return 2; } }'), "停在上一版")

    def test_t09_a_domain_abi_that_the_running_supervisor_cannot_load_is_rejected(self):
        _write(self.run, "main-supervisor.cjs", self.SUPERVISOR)
        self.adopt(self.repo)
        a = self.wt("wt-abi")
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"abi: 1", b"abi: 2"))
        code, report, out = self.run_json(a, ["--reason", "abi", "--files", "domain-git.cjs"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "CONFLICT", out)
        self.assertEqual([c["kind"] for c in report["detail"]["conflicts"]], ["ABI_MISMATCH"])
        self.assertEqual((report["detail"]["conflicts"][0]["ours"], report["detail"]["conflicts"][0]["theirs"]), (1, 2))
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), DOMAIN_GIT, "没有落盘：监督核装配时会拒，不如在这里拒")
        self.assertEqual(self.sup.published, [], "没有发布任何就绪清单")
        # 与监督核同 abi 的改动照常
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 61"))
        code, report, out = self.run_json(a, ["--reason", "abi-ok", "--files", "domain-git.cjs"])
        self.assertEqual(code, 0, out)

    def test_t09_two_domain_files_cannot_claim_one_id(self):
        _write(self.run, "main-supervisor.cjs", self.SUPERVISOR)
        self.adopt(self.repo)
        a = self.wt("wt-id")
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b'id: "git"', b'id: "settings"'))
        code, report, out = self.run_json(a, ["--reason", "id", "--files", "domain-git.cjs"])
        self.assertEqual(code, 1, out)
        kinds = sorted({c["kind"] for c in report["detail"]["conflicts"]})
        self.assertEqual(kinds, ["ID_MISMATCH", "RESOURCE_EXCLUSIVE"], out)
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), DOMAIN_GIT)

    def test_t09_without_a_readable_supervisor_the_abi_check_says_so_instead_of_guessing(self):
        self.adopt(self.repo)
        a = self.wt("wt-abi-unknown")
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"abi: 1", b"abi: 2"))
        code, report, out = self.run_json(a, ["--reason", "abi", "--dry-run"])
        self.assertEqual(report["outcome"], "NO_CHANGE", "读不到监督核的 abi：静态契约不下结论，留给监督核装配时自己拒")
        self.assertIn("abi", json.dumps(report.get("recovery") or {}).lower() + out.lower())


class Hot3BoundaryTests(Hot3Fixture):
    """T10：路径穿越、符号链接、硬链接与损坏对象——拒绝越界，绝不读／写用户路径。"""

    @needs_symlink
    def test_t10_traversal_symlinks_and_corrupt_objects_are_refused(self):
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        for bad in ("../../" + "a" * 53, "A" * 64, "", "abc", "../" + "b" * 60):
            with self.assertRaises(hot3.Hot3Error) as caught:
                store.get(bad)
            self.assertEqual(caught.exception.code, "CORRUPT", bad)
        with self.assertRaises(hot3.Hot3Error) as caught:
            store.get("0" * 64)   # 形状对但不存在的对象
        self.assertEqual(caught.exception.code, "CORRUPT")
        # 越界或不认识的文件名：根本不进冻结范围
        code, out = self.main(self.repo, ["--reason", "x", "--files", "../evil.py"])
        self.assertIn("不是可部署的文件", out)
        self.assertFalse((self.base / "evil.py").exists())
        code, out = self.main(self.repo, ["--reason", "x", "--files", "/etc/passwd"])
        self.assertIn("不是可部署的文件", out)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 5"))
        code, report, out = self.run_json(a, ["--reason", "a", "--wait", "0", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        data = self.store()
        task_id = self.task_id(a)
        sha = data["composition"]["files"]["zusage.py"]["sha"]
        obj = store.object_path(sha)
        precious = self.base / "user-precious.py"
        precious.write_bytes(b"USER DATA\n")
        # 对象被换成指向用户文件的符号链接：拒绝执行，不读它、不改它
        obj.unlink()
        obj.symlink_to(precious)
        self.assertTrue(obj.is_symlink())
        with self.assertRaises(hot3.Hot3Error) as caught:
            store.get(sha)
        self.assertEqual(caught.exception.code, "CORRUPT")
        self.assertEqual(precious.read_bytes(), b"USER DATA\n")
        self.assertTrue(obj.is_symlink(), "坏对象原样留着：修复靠人工，工具不替人删")
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "CORRUPT", out)
        self.assertEqual(precious.read_bytes(), b"USER DATA\n")
        # 同名不同内容的对象：绝不覆盖
        obj.unlink()
        obj.write_bytes(b"TAMPERED\n")
        obj.chmod(0o444)
        with self.assertRaises(hot3.Hot3Error) as caught:
            store.put(PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 5"))
        self.assertEqual(caught.exception.code, "CORRUPT")
        self.assertEqual(obj.read_bytes(), b"TAMPERED\n", "不悄悄「修好」被改动的对象")
        # 可写硬链接：拒绝（禁止经别的名字改写已发布的字节）
        obj.unlink()
        store.put(PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 5"))
        alias = self.base / "alias.py"
        os.link(obj, alias)
        with self.assertRaises(hot3.Hot3Error) as caught:
            store.get(sha)
        self.assertEqual(caught.exception.code, "CORRUPT")
        alias.unlink()
        self.assertEqual(store.get(sha), PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 5"))
        # 修订记录被换成符号链接：损坏拒绝执行，用户文件不动
        rev = store.rev_path(task_id, data["composition"]["tasks"][task_id])
        keep = rev.read_bytes()
        rev.unlink()
        rev.symlink_to(precious)
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "CORRUPT", out)
        self.assertEqual(precious.read_bytes(), b"USER DATA\n")
        rev.unlink()
        rev.write_bytes(keep)
        # 权威清单是符号链接
        manifest = store.manifest_path
        keep = manifest.read_bytes()
        manifest.unlink()
        manifest.symlink_to(precious)
        self.assertTrue(hot3.layer_active(self.run), "损坏的层同样不许旧工具绕过协议")
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "CORRUPT", out)
        self.assertEqual(precious.read_bytes(), b"USER DATA\n")
        manifest.unlink()
        manifest.write_bytes(keep)
        code, report, out = self.run_json(a, ["--verify"])
        self.assertNotEqual(report["outcome"], "CORRUPT", out)

    @needs_symlink
    def test_t10_a_runtime_file_that_is_a_symlink_is_never_written_through(self):
        """运行目录里的部署目标是符号链接（指向用户的文件）：不写穿它，也不悄悄把链接换成普通文件——按受保护拒绝。"""
        self.adopt(self.repo)
        precious = self.base / "user-kernel.py"
        target = self.run / "zusage.py"
        data = target.read_bytes()
        target.unlink()
        precious.write_bytes(data)
        target.symlink_to(precious)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 6"))
        code, report, out = self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        self.assertEqual(precious.read_bytes(), data, "用户文件一个字节都没动")
        self.assertTrue(target.is_symlink(), "链接也没有被换成普通文件")
        self.assertEqual(report["outcome"], "PROTECTED", out)
        self.assertEqual(report["detail"]["links"][0]["name"], "zusage.py")
        self.assertEqual(code, 1, out)
        # 链接指向的字节已经等于候选（不需要写）：不算受保护
        _write(a, "zusage.py", data)
        code, report, out = self.run_json(a, ["--reason", "same", "--files", "zusage.py"])
        self.assertNotEqual(report["outcome"], "PROTECTED", out)
        self.assertTrue(target.is_symlink())


def _js_junk(k):
    """能当 turn-stats.js 部署的「垃圾」字节（合法 JS）：回收用例里既当不可达对象，又会被后续发布接回来。"""
    return ("var G%d = 1;\n" % k).encode() * 64


class Hot3GcTests(Hot3Fixture):
    """T11：回收与候选激活、回滚同时发生——可达对象一个不少，垃圾才删；根集算不出来就一个都不删。"""

    def _junk(self, count=3, age=7200):
        store = hot3.Store(self.run)
        made = []
        for k in range(count):
            sha = store.put(_js_junk(k))
            path = store.object_path(sha)
            os.utime(path, (time.time() - age, time.time() - age))
            made.append(sha)
        return made

    def _mature_plan(self, age=7200):
        plan_path = self.run / ".main-gen" / "hot3" / hot3.GC_PLAN
        plan = json.loads(plan_path.read_text(encoding="utf-8"))
        plan["objects"] = {sha: time.time() - age for sha in plan["objects"]}
        plan_path.write_text(json.dumps(plan), encoding="utf-8")
        return plan

    def _refs(self):
        """根集是「记录里出现过的对象摘要」的超集（向量摘要、内容摘要这类不是对象的串也在里面）：只拿它判成员，
        完整性由 --verify 按精确的可达对象集来查。"""
        return hot3.reachable_objects(hot3.Store(self.run), self.store())

    def test_t11_gc_keeps_everything_reachable_across_activation_and_rollback(self):
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 8"))
        self.run_json(a, ["--reason", "a1", "--files", "zusage.py"])
        junk = self._junk(3)
        # 第一步：写计划。此刻什么都没删
        code, report, out = self.run_json(a, ["--gc"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["outcome"], "NO_CHANGE", out)
        self.assertEqual(report["recovery"]["garbage"], 3, out)
        self.assertEqual(sorted(report["recovery"]["candidates"]), sorted(junk))
        self.assertTrue((self.run / ".main-gen" / "hot3" / hot3.GC_PLAN).is_file())
        self.assertTrue(all(store.object_path(sha).exists() for sha in junk), "写计划不删对象")
        # 第二步：宽限期没满，不删
        code, report, out = self.run_json(a, ["--gc", "--gc-apply"])
        self.assertEqual(report["outcome"], "NO_CHANGE", out)
        self.assertEqual(report["recovery"]["deleted"], [])
        self.assertEqual(len(report["recovery"]["kept"]), 3, out)
        # 期间发生的两件事：B 的发布把其中一个「垃圾」接了回来（它的修订字节恰好等于那个对象）；A 又发了一版
        _write(b, "turn-stats.js", _js_junk(1))
        self.run_json(b, ["--reason", "b1", "--files", "turn-stats.js"])
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 8", b"OMEGA = 9"))
        self.run_json(a, ["--reason", "a2", "--files", "zusage.py"])
        self.assertIn(junk[1], self._refs(), "被发布接回来的对象此刻可达")
        # 宽限期满后执行：锁内重算根集——接回来的那个留下，其余两个垃圾删掉
        self._mature_plan()
        code, report, out = self.run_json(a, ["--gc", "--gc-apply"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["outcome"], "ACTIVE", out)
        self.assertEqual(sorted(d["sha"] for d in report["recovery"]["deleted"]), sorted([junk[0], junk[2]]), out)
        self.assertFalse(store.object_path(junk[0]).exists())
        self.assertFalse(store.object_path(junk[2]).exists())
        self.assertTrue(store.object_path(junk[1]).exists(), "计划写完之后才变可达的对象不删")
        # 可达对象一个不少：全部修订（含 A2，回滚要用）、基线、组合、事务、幂等表
        code, report, out = self.run_json(a, ["--verify"])
        self.assertIn(report["outcome"], ("PASS", "UNVERIFIED"), out)
        self.assertEqual(report["recovery"]["problems"], [], out)
        # 回滚仍然做得到：A2 → A1 用的旧对象都在
        code, report, out = self.run_json(a, ["--rollback", "--reason", "rb"])
        self.assertIn(b"OMEGA = 8", (self.run / "zusage.py").read_bytes(), out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), _js_junk(1), "B 的贡献不受影响")
        # 再回收一轮：上一轮回滚产生的失效对象进计划；没有可删的
        code, report, out = self.run_json(a, ["--gc", "--gc-apply"])
        self.assertEqual(report["recovery"]["deleted"], [], out)

    @needs_symlink
    def test_t11_gc_refuses_when_reachability_cannot_be_proven(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 3"))
        self.run_json(a, ["--reason", "a1", "--files", "zusage.py"])
        junk = self._junk(2)
        self.run_json(a, ["--gc"])
        self._mature_plan()
        store = hot3.Store(self.run)
        task_id = self.task_id(a)
        manifest = store.load()
        rev = store.rev_path(task_id, manifest["tasks"][task_id]["rev"])
        keep = rev.read_bytes()
        precious = self.base / "user.py"
        precious.write_bytes(b"USER\n")
        rev.unlink()
        rev.symlink_to(precious)
        code, report, out = self.run_json(a, ["--gc", "--gc-apply"])
        self.assertEqual(report["outcome"], "CORRUPT", out)
        self.assertTrue(all(store.object_path(sha).exists() for sha in junk), "证明不了可达性：一个都不删")
        self.assertEqual(precious.read_bytes(), b"USER\n")
        rev.unlink()
        rev.write_bytes(keep)
        # 损坏的权威清单同理
        code, report, out = self.run_json(a, ["--gc", "--gc-apply"])
        self.assertEqual(report["outcome"], "ACTIVE", out)
        self.assertEqual(len(report["recovery"]["deleted"]), 2, out)

    def test_t11_stale_temp_files_and_hard_links(self):
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        junk = self._junk(1)
        old_tmp = store.object_path(junk[0]).parent / ("0123456789abcdef.stale123.tmp")
        old_tmp.write_bytes(b"left by a crashed writer\n")
        os.utime(old_tmp, (time.time() - 7200, time.time() - 7200))
        fresh_tmp = store.object_path(junk[0]).parent / ("fedcba9876543210.fresh123.tmp")
        fresh_tmp.write_bytes(b"being written right now\n")
        self.run_json(self.repo, ["--gc"])
        self._mature_plan()
        alias = self.base / "alias-of-junk"
        os.link(store.object_path(junk[0]), alias)   # 垃圾对象被别处硬链接：形状不对，不碰
        code, report, out = self.run_json(self.repo, ["--gc", "--gc-apply"])
        self.assertEqual(report["outcome"], "ACTIVE", out)   # 清掉了陈旧临时文件
        self.assertFalse(old_tmp.exists(), "崩溃写者留下的旧临时文件按名字即可证明归属：清掉")
        self.assertTrue(fresh_tmp.exists(), "刚开的临时文件（没满宽限期）不动")
        self.assertEqual(report["recovery"]["deleted"], [], out)
        self.assertTrue(any("硬链接" in k["why"] for k in report["recovery"]["kept"]), out)
        self.assertTrue(store.object_path(junk[0]).exists())
        alias.unlink()

    def test_t11_the_store_cap_refuses_new_writes_until_gc_frees_room(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        big = hot3.Store(self.run).put(b"/* big */\n" * 120000)   # 1.2MB：超过 1MB 的上限
        os.utime(hot3.Store(self.run).object_path(big), (time.time() - 7200, time.time() - 7200))
        code, report, out = self.run_json(a, ["--gc", "--gc-cap-mb", "1"])
        self.assertEqual(code, 0, out)
        self.assertEqual(self.store()["limits"]["objectStoreBytes"], 1048576, "保留上限写进权威清单（可配）")
        self.assertTrue(report["recovery"]["overLimit"], out)
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 2"))
        code, report, out = self.run_json(a, ["--reason", "cap", "--files", "zusage.py"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "STORE_FULL", out)
        self.assertIn("--gc --gc-apply", report["advice"])
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE, "拒绝新写：没有写入")
        self.assertEqual(self.store()["generation"], 0)
        # 过了宽限期：下一次写入自己先把垃圾回收掉，再继续
        self._mature_plan()
        code, report, out = self.run_json(a, ["--reason", "cap", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)   # 宿主离线：已落盘
        self.assertEqual(report["outcome"], "STAGED_OFFLINE", out)
        self.assertIn(b"OMEGA = 2", (self.run / "zusage.py").read_bytes())
        self.assertFalse(hot3.Store(self.run).object_path(big).exists(), "超限触发的那次回收清掉了过期的垃圾")
        total = sum(row["size"] for row in hot3.list_objects(hot3.Store(self.run))[0].values())
        self.assertLessEqual(total, 1048576, "回收后回到上限之内")

    def test_t11_the_cap_in_a_dry_run_is_only_a_preview_and_never_reaches_the_manifest(self):
        """--gc --gc-cap-mb N --dry-run 是「查看」：按将会变成的上限出视图，但权威清单字节不动、上限不写、回收计划不写、
        一个对象不删；随后不带 --dry-run 再跑，上限才持久化（2026-12-24 收口审查：干跑曾把上限写进权威清单）。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        big = hot3.Store(self.run).put(b"/* big */\n" * 120000)   # 1.2MB：超过 1MB 的上限
        os.utime(hot3.Store(self.run).object_path(big), (time.time() - 7200, time.time() - 7200))
        store = hot3.Store(self.run)
        plan_path = self.run / ".main-gen" / "hot3" / hot3.GC_PLAN
        manifest_before, plan_before = store.manifest_path.read_bytes(), plan_path.read_bytes() if plan_path.exists() else None
        code, report, out = self.run_json(a, ["--gc", "--gc-cap-mb", "1", "--dry-run"])
        self.assertEqual((code, report["outcome"]), (0, "NO_CHANGE"), out)
        self.assertEqual((report["recovery"]["dryRun"], report["recovery"]["limitChanged"]), (True, False), out)
        self.assertEqual((report["recovery"]["limitBytes"], report["recovery"]["overLimit"]), (1048576, True), "视图按将会变成的上限算")
        self.assertIn("上限将是 1 MiB（没有写进权威清单）", report["message"], out)
        self.assertEqual(store.manifest_path.read_bytes(), manifest_before, "干跑不改权威清单")
        self.assertEqual(plan_path.read_bytes() if plan_path.exists() else None, plan_before, "干跑不写回收计划")
        self.assertTrue(store.object_path(big).exists(), "干跑不删对象")
        self.assertNotEqual((self.store().get("limits") or {}).get("objectStoreBytes"), 1048576, "上限没有写进去")
        code, report, out = self.run_json(a, ["--gc", "--gc-cap-mb", "1"])
        self.assertEqual((code, report["recovery"]["limitChanged"]), (0, True), out)
        self.assertEqual(self.store()["limits"]["objectStoreBytes"], 1048576, "不带 --dry-run 才持久化")

    def test_t11_the_store_does_not_grow_with_every_overlay_deploy(self):
        """写放大：每发一次 overlay.js，对象库不再净涨一份产物。修订里只有分片增量（不存产物级快照）；被换下的上一代
        产物在提交时收走；终态事务日志与幂等请求只是历史，不钉住对象；回滚按修订链重建产物，照常可用；基线永远都在。
        基准实测过反例：每次发布涨 12.8MB、约 160 次撞满 2048MB 上限后一律 STORE_FULL、回收也救不回来。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        store = hot3.Store(self.run)

        def cas():
            objects, _tmp, _odd = hot3.list_objects(store)
            return len(objects), sum(row["size"] for row in objects.values())
        baseline_sha = self.store()["baseline"]["files"]["overlay.js"]["sha"]
        products, growth = [], []
        before = cas()
        for i in range(6):
            _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = %d;" % (20 + i)))
            code, report, out = self.run_json(a, ["--reason", "w%d" % i, "--wait", "0", "--files", "overlay.js",
                                                  *(["--request-id", "w-first"] if i == 0 else [])])
            self.assertEqual(code, 3, out)
            manifest = self.store()
            products.append(manifest["composition"]["files"]["overlay.js"]["sha"])
            rev = store.read_rev(self.task_id(a), manifest["tasks"][self.task_id(a)]["rev"])
            self.assertEqual(rev.get("products") or {}, {}, "修订里不存产物级快照：只有分片增量")
            self.assertEqual(store.read_tx(manifest["head"]).get("swept") or [], [] if i == 0 else store.read_tx(manifest["head"])["swept"])
            now = cas()
            growth.append((now[0] - before[0], now[1] - before[1]))
            before = now
        self.assertLessEqual(max(g[0] for g in growth), 4, "每次发布的净增长只有改动分片的旧／新字节与新一代产物（对象数）：" + str(growth))
        self.assertTrue(store.has(products[-1]), "在用组合的产物在")
        self.assertFalse(any(store.has(sha) for sha in products[1:-1]), "被换下的各代产物都已收走")
        self.assertTrue(store.has(baseline_sha), "基线对象永远都在")
        refs = hot3.reachable_objects(store, self.store())
        self.assertFalse(any(sha in refs for sha in products[1:-1]), "终态事务日志与幂等请求不再钉住上一代产物")
        code, report, out = self.run_json(a, ["--gc", "--dry-run"])
        self.assertEqual((report["recovery"]["garbage"], report["recovery"]["garbageBytes"]), (0, 0), out)
        # 回滚三次：产物按修订链重建，回到第 3 代那一版
        for _ in range(3):
            code, report, out = self.run_json(a, ["--rollback", "--reason", "rb", "--wait", "0"])
            self.assertEqual(code, 3, out)
        self.assertIn(b"var B = 22", (self.run / "overlay.js").read_bytes())
        self.assertTrue(store.has(self.store()["composition"]["files"]["overlay.js"]["sha"]))
        code, report, out = self.run_json(a, ["--verify"])
        self.assertIn(report["outcome"], ("PASS", "UNVERIFIED"), out)
        self.assertEqual(report["recovery"]["problems"], [], out)
        # 幂等重放：历史请求的结果照常拿回（它只是报告）
        code, report, out = self.run_json(a, ["--reason", "w0", "--wait", "0", "--files", "overlay.js", "--request-id", "w-first"])
        self.assertEqual((code, report["outcome"], report.get("replayed")), (3, "STAGED_OFFLINE", True), out)
        self.assertEqual((self.run / "overlay.js").read_bytes().count(b"var B = 22"), 1, "重放没有再写盘")

    def test_t11_objects_a_pending_transaction_still_needs_are_never_collected(self):
        """提交后随手收走的是「旧组合里没人再引用的」：未决事务自己的前后镜像（接管与补偿要读）与基线对象不在其列。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 31"))
        code, out = self.cli(a, "--reason", "crash", "--files", "overlay.js", fault={"activate:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        store = hot3.Store(self.run)
        tx = store.read_tx(self.store()["pending"][0])
        write = next(w for w in tx["writes"] if w["name"] == "overlay.js")
        refs = hot3.reachable_objects(store, self.store())
        self.assertIn(write["post"], refs, "未决事务的后镜像可达")
        self.assertIn(write["pre"], refs, "未决事务的前镜像可达（补偿要按它还原）")
        self.assertTrue(store.object_path(write["post"]).is_file() and store.object_path(write["pre"]).is_file())
        # 另一棵树来发布：先接管这笔未决事务（写盘与发布都完成了：按回执提交），自己的事务再提交；两次提交的收走都不碰基线与在用组合
        b = self.wt("wt-b")
        _write(b, "src/overlay/01-part-a.js", PART_A.replace(b"var A = 1;", b"var A = 32"))
        code, report, out = self.run_json(b, ["--reason", "b", "--wait", "0", "--files", "overlay.js"])
        self.assertEqual(code, 3, out)
        manifest = self.store()
        self.assertEqual(manifest["pending"], [])
        self.assertEqual(manifest["generation"], 2)
        self.assertIn(b"var B = 31", (self.run / "overlay.js").read_bytes())
        self.assertIn(b"var A = 32", (self.run / "overlay.js").read_bytes())
        self.assertTrue(store.has(manifest["baseline"]["files"]["overlay.js"]["sha"]))
        self.assertTrue(store.has(manifest["composition"]["files"]["overlay.js"]["sha"]))
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["recovery"]["problems"], [], out)
        # 紧急回退：回到上一可信组合，产物按修订链重建
        code, report, out = self.run_json(a, ["--undo-last", "--reason", "back", "--wait", "0"])
        self.assertEqual(code, 3, out)
        self.assertNotIn(b"var A = 32", (self.run / "overlay.js").read_bytes())
        self.assertIn(b"var B = 31", (self.run / "overlay.js").read_bytes())
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["recovery"]["problems"], [], out)

    def test_t12_gc_grace_is_validated_and_applied_instead_of_crashing(self):
        """`--gc --gc-grace N`：合法值照常写回收计划，宽限期如实出现在回执里；小于下限是用法错误——退出码 2、不写计划。
        此前两种都在参数校验处 UnboundLocalError（协议模块在校验之后才装载——每日巡检 2026-12-25 WDA-480）。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        plan = self.run / ".main-gen" / "hot3" / hot3.GC_PLAN
        for grace in ("600", "30"):
            code, report, out = self.run_json(a, ["--gc", "--gc-grace", grace])
            self.assertEqual((code, report["outcome"], report["recovery"]["graceSeconds"]), (0, "NO_CHANGE", int(grace)), out)
        self.assertTrue(plan.is_file(), "合法的 --gc-grace 照常写回收计划")
        plan.unlink()
        code, out = self.cli(a, "--gc", "--gc-grace", "10")
        self.assertEqual(code, 2, out)
        self.assertNotIn("Traceback", out)
        self.assertIn("gc-grace", out)
        self.assertFalse(plan.exists(), "用法错误：没有写计划")


class Hot3WatchTests(Hot3Fixture):
    """B04：--watch 的保存风暴合成一批、生成物写回不触发、自己的写入不触发、关停可排空。"""

    def _wait(self, predicate, timeout=10):
        deadline = time.time() + timeout
        while time.time() < deadline:
            if predicate():
                return True
            time.sleep(0.02)
        return False

    def test_b04_watch_merges_a_save_storm_and_drains_on_stop(self):
        self.adopt(self.repo)
        a = self.wt("wt-watch")
        logs, batches, flag = [], [], {"stop": False}

        def renderer(node, port):
            return True, [{"url": "http://localhost:51773/index.html", "digest": hot3.disk_digest(self.run / "overlay.js"), "gen": 7}]
        co = coordinator(self.run, tool_dir=a, evidence=renderer, pids=lambda: {4321}, alive=lambda pid: True, wait=0,
                              log=logs.append)
        worker = threading.Thread(target=co.watch, kwargs=dict(work_dir=a, reason="watch", interval=0.05, quiet=0.15,
                                                                stop=lambda: flag["stop"], on_batch=batches.append), daemon=True)
        worker.start()
        try:
            time.sleep(0.4)
            self.assertEqual(batches, [], "输入没变就不发布")
            # 保存风暴：12 次保存、每次间隔 30ms（都在静默窗内）→ 一批
            for k in range(12):
                _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = %d" % (k + 1)))
                time.sleep(0.03)
            self.assertTrue(self._wait(lambda: len(batches) == 1), logs)
            time.sleep(0.5)
            self.assertEqual(len(batches), 1, "连续保存合成一批，不自触发")
            self.assertEqual(batches[0]["outcome"], "UNVERIFIED", logs)   # 常驻进程集合没变：待验证（宿主离线时是 STAGED_OFFLINE）
            self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 12"), "一批带的是最后一次保存")
            self.assertEqual(self.store()["generation"], 1, "只前进一代")
            self.assertEqual(hot3.Store(self.run).read_tx(batches[0]["tx"]["txId"])["reason"], "watch", "批次的来源记的是 watch")
            # 生成物写回：根目录的产物（构建输出）不在监听面里
            _write(a, "overlay.js", self.overlay[:-1] + b" ")
            time.sleep(0.6)
            self.assertEqual(len(batches), 1, "生成物写回不触发")
            # 真实输入变化：第二批
            _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 7"))
            self.assertTrue(self._wait(lambda: len(batches) == 2), logs)
            self.assertEqual(batches[1]["outcome"], "ACTIVE", logs)   # 渲染端取证替身答「盘上的摘要」：换到新产物即已验证
            self.assertEqual(batches[1]["watch"]["batch"], 2)
            time.sleep(0.5)
            self.assertEqual(len(batches), 2, "同一份输入不会被反复重发（没有自触发）")
            # 关停：置停位后线程排空退出；之后的变化不再发布
            flag["stop"] = True
            worker.join(10)
            self.assertFalse(worker.is_alive(), "关停后必须退出")
            _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 12", b"OMEGA = 99"))
            time.sleep(0.4)
            self.assertEqual(len(batches), 2)
            self.assertIn(b"OMEGA = 12", (self.run / "zusage.py").read_bytes())
        finally:
            flag["stop"] = True
            worker.join(10)

    def test_b04_watch_needs_an_active_layer_and_reports_a_rejected_batch(self):
        a = self.wt("wt-w")
        co = coordinator(self.run, tool_dir=a, evidence=lambda n, p: (False, "x"), pids=lambda: None, wait=0)
        with self.assertRaises(hot3.Hot3Error) as caught:
            co.watch(a, interval=0.05, quiet=0.05)
        self.assertEqual(caught.exception.code, "NOT_ADOPTED")
        # 被挡下的一批（语法错误）如实报出来，watch 不退出，改好之后下一批照常
        self.adopt(self.repo)
        flag = {"stop": False}
        batches = []
        logs = []
        co.log = logs.append
        worker = threading.Thread(target=co.watch, kwargs=dict(work_dir=a, reason="watch", interval=0.05, quiet=0.12,
                                                                stop=lambda: flag["stop"], on_batch=batches.append), daemon=True)
        worker.start()
        try:
            self.assertTrue(self._wait(lambda: any("watch 已启动" in line for line in logs)), "等 watcher 记下初始指纹再改文件")
            _write(a, "turn-stats.js", b"var TS = ;\n")
            self.assertTrue(self._wait(lambda: len(batches) >= 1))
            time.sleep(0.5)
            self.assertEqual(len(batches), 1, "坏的一批只报一次，不反复重试（不自触发、不饥饿）")
            self.assertEqual(batches[0]["kind"], "blocked", batches[0]["message"])
            self.assertEqual(batches[0]["outcome"], "VERIFICATION_FAILED")
            self.assertIn(batches[0]["outcome"], ("REJECTED", "ROLLED_BACK", "VERIFICATION_FAILED"))
            self.assertEqual((self.run / "turn-stats.js").read_bytes(), self.TS, "坏的一批没有落盘")
            self.assertTrue(worker.is_alive(), "一批被挡下不退出")
            _write(a, "turn-stats.js", b"var TS = 4;\n")
            self.assertTrue(self._wait(lambda: len(batches) >= 2))
            self.assertEqual(len(batches), 2)
            self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 4;\n")
        finally:
            flag["stop"] = True
            worker.join(10)

    @unittest.skipIf(os.name == "nt", "Windows 没有 SIGTERM：Popen.terminate() 是 TerminateProcess，排空路径不可达"
                                       "（硬杀后的落点见下一条 Windows 专用用例）")
    def test_b04_cli_watch_drains_on_sigterm_and_writes_one_report(self):
        self.adopt(self.repo)
        a = self.wt("wt-cli-watch")
        report_path = self.base / "watch-report.json"
        proc = subprocess.Popen([sys.executable, "-B", str(Path(a) / "scripts" / "deploy_hot.py"), "--runtime", str(self.run),
                                 "--wait", "0", *node_args(), "--port", "1", "--watch", "--watch-interval", "0.05", "--watch-quiet", "0.15",
                                 "--report-json", str(report_path)],   # --port 1：没有宿主在听，取证立刻落空（测试不碰真实宿主）
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1"),
                                creationflags=deploy_hot._NO_WINDOW)
        try:
            time.sleep(1.2)   # 等它起来（装载、采纳检查）
            _write(a, "turn-stats.js", b"var TS = 21;\n")
            deadline = time.time() + 20
            while time.time() < deadline and (self.run / "turn-stats.js").read_bytes() != b"var TS = 21;\n":
                time.sleep(0.1)
            self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 21;\n", "真进程里的 --watch 发布了一批")
            proc.terminate()   # SIGTERM：排空后正常退出
            out, _ = proc.communicate(timeout=30)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.communicate()
        self.assertEqual(proc.returncode, 3, out.decode("utf-8", "replace"))   # 宿主离线：已落盘待验证
        text = out.decode("utf-8", "replace")
        self.assertIn("STAGED_OFFLINE", text)
        self.assertIn("收到停止信号", text)
        self.assertTrue(report_path.is_file(), text)
        report = json.loads(report_path.read_text(encoding="utf-8"))
        self.assertEqual(report["recovery"]["watch"]["count"], 1, text)
        self.assertEqual(report["recovery"]["watch"]["stopped"], True)
        self.assertEqual(report["recovery"]["watch"]["signal"], 15)

    @unittest.skipUnless(os.name == "nt", "Windows 专用：没有 SIGTERM，关停只能是硬杀")
    def test_b04_cli_watch_hard_killed_after_a_batch_leaves_a_consistent_store_on_windows(self):
        """Windows 上关停只有 TerminateProcess（不经排空）：一批已落盘后被硬杀，权威清单与盘面必须一致、没有未决事务
        留下来挡住之后的发布——下一条发布照常落盘。（每日巡检 2026-12-25，WDA-479）"""
        self.adopt(self.repo)
        a = self.wt("wt-cli-watch-kill")
        proc = subprocess.Popen([sys.executable, "-B", str(Path(a) / "scripts" / "deploy_hot.py"), "--runtime", str(self.run),
                                 "--wait", "0", *node_args(), "--port", "1", "--watch", "--watch-interval", "0.05", "--watch-quiet", "0.15"],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1"),
                                creationflags=deploy_hot._NO_WINDOW)
        try:
            time.sleep(1.2)   # 等它起来（装载、采纳检查）
            _write(a, "turn-stats.js", b"var TS = 31;\n")
            # 等这一批走到终态（提交：代次前进）再杀——文件落盘只说明写盘那一步过了，此刻事务还在途
            deadline = time.time() + 20
            while time.time() < deadline and self.store()["generation"] != 1:
                time.sleep(0.1)
            self.assertEqual(self.store()["generation"], 1, "真进程里的 --watch 把一批发完并提交了")
            self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 31;\n")
            proc.kill()
            proc.communicate(timeout=30)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.communicate()
        self.assertNotEqual(proc.returncode, 0)
        manifest = self.store()
        self.assertEqual(manifest["generation"], 1)
        self.assertEqual(manifest["pending"], [], "一批落盘之后被硬杀：没有未决事务")
        for name, entry in manifest["composition"]["files"].items():
            self.assertEqual(hot3.disk_digest(self.run / name), entry.get("sha"), "%s 的磁盘字节等于活动组合" % name)
        # 之后的发布照常：硬杀留下的锁文件不挡路
        _write(a, "turn-stats.js", b"var TS = 32;\n")
        code, out = self.cli(a, "--reason", "after-kill", "--port", "1", "--files", "turn-stats.js")
        self.assertEqual(code, 3, out)   # 宿主离线：已落盘待验证
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 32;\n")


class Hot3PreviewTests(Hot3Fixture):
    def _marker(self):
        path = self.run / ".main-gen" / "hot3-preview.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"schema": 1, "isolated": True}), encoding="utf-8")

    def test_preview_requires_an_isolated_marked_root_and_never_probes_the_host(self):
        self.adopt(self.repo)
        a = self.wt("wt-p")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 31"))
        probed = []

        def evidence(node, port):
            probed.append(port)
            return True, [{"url": "http://localhost:51773/index.html", "digest": hot3.disk_digest(self.run / "overlay.js"), "gen": 7}]
        # 没有隔离标记：拒
        with self.assertRaises(SystemExit):
            self.main(a, ["--preview", "--reason", "pv", "--files", "zusage.py"], renderer=evidence)
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE)
        # 默认运行目录（共享实例）：哪怕带着标记也拒——把默认值指到夹具目录上验证这条判定，绝不碰真实目录
        self._marker()
        with mock.patch.object(deploy_hot, "DEFAULT_RUNTIME", str(self.run)):
            with self.assertRaises(SystemExit):
                deploy_hot.main(["--preview", "--reason", "pv", "--runtime", str(self.run), "--wait", "0"])
        # 带标记的隔离根：发布，但不探宿主、不等取证
        code, report, out = self.run_json(a, ["--preview", "--reason", "pv", "--wait", "90", "--files", "zusage.py"], renderer=evidence,
                                          pids=lambda: probed.append("pids") or {1})
        self.assertEqual(code, 3, out)
        self.assertTrue(report["preview"])
        self.assertEqual(probed, [], "预览不探真实宿主、不查常驻进程")
        self.assertEqual(report["evidence"]["renderer"], None)
        self.assertIn(b"OMEGA = 31", (self.run / "zusage.py").read_bytes())
        # 标记写得不合规（isolated 不是 true）：拒
        (self.run / ".main-gen" / "hot3-preview.json").write_text(json.dumps({"schema": 1, "isolated": "yes"}), encoding="utf-8")
        with self.assertRaises(SystemExit):
            self.main(a, ["--preview", "--reason", "pv2", "--files", "zusage.py"], renderer=evidence)


class Hot3ForkMovedTests(Hot3Fixture):
    """R05：合并、squash、rebase、部分摘取、冲突基线——无重复贡献；无法证明的保持现状（分叉点没动才按增量走）。"""

    FULL = PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 7").replace(b"OMEGA = 7\n", b"OMEGA = 7\nEXTRA = 1\n")

    def _commit(self, tree, message, *paths):
        paths = paths or ("zusage.py",)
        self._git(tree, "add", "--", *paths)   # 只提交点名文件：构建器子进程留下的 __pycache__ 不进提交
        self._git(tree, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", message)

    def _main_gets(self, data, message="upstream"):
        _write(self.repo, "zusage.py", data)
        self._commit(self.repo, message)

    def test_r05_squash_merged_upstream_keeps_the_contribution_instead_of_duplicating_or_dropping_it(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", self.FULL)
        self._commit(a, "a-full")
        code, report, out = self.run_json(a, ["--reason", "a1", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        active = self.store()["tasks"][self.task_id(a)]["rev"]
        # 上游把这份改动 squash 进了主干；本树 rebase 到新主干后自己的提交成了空提交
        self._main_gets(self.FULL, "squash of a")
        self._git(a, "rebase", "-q", "main")
        self.assertEqual((a / "zusage.py").read_bytes(), self.FULL)
        code, report, out = self.run_json(a, ["--reason", "a2", "--files", "zusage.py"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "FORK_MOVED", "运行目录的基线还没有这份内容：退掉本任务就会丢，重复叠加又会重复——保持现状")
        self.assertEqual(self.store()["tasks"][self.task_id(a)]["rev"], active, "活动修订没动")
        self.assertEqual((self.run / "zusage.py").read_bytes(), self.FULL, "运行目录原样")
        self.assertEqual(self.store()["generation"], 1)
        fork = report["recovery"]["fork"]
        self.assertEqual(fork["now"], self._git(self.repo, "rev-parse", "main"), "报的是此刻的分叉点（rebase 之后的主干）")
        self.assertNotEqual(fork["before"], fork["now"], "与上一版冻结时的分叉点不同")
        self.assertIn("EXTRA = 1", json.dumps(report["recovery"]["unproven"]))
        self.assertIn("--rollback", report["advice"])
        # 显式停用才退掉：运行目录回到基线、任务停用（修订留着可 --resume）
        code, report, out = self.run_json(a, ["--suspend", "--reason", "drop"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE)
        manifest = self.store()
        self.assertEqual(manifest["tasks"][self.task_id(a)]["state"], "suspended")
        self.assertNotIn(self.task_id(a), manifest["composition"]["tasks"])
        self.assertEqual(manifest["generation"], 2)

    def test_r05_the_same_bytes_from_another_task_make_the_retirement_provable(self):
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "zusage.py", self.FULL)
        self._commit(a, "a-full")
        code, report, out = self.run_json(a, ["--reason", "a1", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        _write(b, "zusage.py", self.FULL)
        code, report, out = self.run_json(b, ["--reason", "b1", "--files", "zusage.py"])   # 同字节：去重、双归属
        self.assertEqual((code, report["outcome"]), (0, "EQUIVALENT"), out)
        self.assertEqual(self.store()["generation"], 1, "同字节不建代")
        self._main_gets(self.FULL)
        self._git(a, "rebase", "-q", "main")
        code, report, out = self.run_json(a, ["--reason", "a2", "--files", "zusage.py"])
        self.assertEqual(report["outcome"], "EQUIVALENT", out)   # 上一版加过的每一行 B 都带着：退栈不改内容，也不重复
        self.assertEqual((self.run / "zusage.py").read_bytes(), self.FULL)
        tasks = self.store()["tasks"]
        self.assertEqual(tasks[self.task_id(a)]["rev"], None, "A 的贡献退栈")
        self.assertTrue(tasks[self.task_id(b)]["rev"], "B 仍在")

    def test_r05_a_plain_rebase_carries_the_residual_and_leaves_unrelated_main_changes_out(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", self.FULL)
        self._commit(a, "a-full")
        code, report, out = self.run_json(a, ["--reason", "a1", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        old_rev = self.store()["tasks"][self.task_id(a)]["rev"]
        # 主干前进了一步无关改动（turn-stats.js），本树 rebase 上去：残差就是原来的那份
        _write(self.repo, "turn-stats.js", b"var TS = 3;\n")
        self._commit(self.repo, "main moves on", "turn-stats.js")
        self._git(a, "rebase", "-q", "main")
        code, report, out = self.run_json(a, ["--reason", "a2", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["outcome"], "EQUIVALENT", "字节没变、只是修订换了分叉点：等效，不重载")
        self.assertNotEqual(self.store()["tasks"][self.task_id(a)]["rev"], old_rev, "按新分叉点重新冻结的修订替换上一版")
        self.assertEqual((self.run / "zusage.py").read_bytes(), self.FULL, "贡献原样带过去，不重复")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), self.TS, "主干那步无关改动不随任务进来（它属于基线更新）")

    def test_r05_a_partial_cherry_pick_upstream_is_kept_as_is_until_provable(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", self.FULL)
        self._commit(a, "a-full")
        code, report, out = self.run_json(a, ["--reason", "a1", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        active = self.store()["tasks"][self.task_id(a)]["rev"]
        self.assertTrue(active)
        # 上游只摘走了 EXTRA 那一行；rebase 之后本树的残差只剩 OMEGA
        self._main_gets(PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 1\nEXTRA = 1\n"), "cherry-pick part")
        # rebase 在这一行上打架（两边都动了 OMEGA 那行附近）：开发者手工解决成「取自己的 OMEGA、保留上游的 EXTRA」
        clash = subprocess.run(["git", "-C", str(a), "rebase", "-q", "main"], capture_output=True, env=dict(os.environ, GIT_EDITOR="true"))
        self.assertNotEqual(clash.returncode, 0, "这次 rebase 确实在这一行上打架：" + clash.stdout.decode("utf-8", "replace"))
        self.assertRegex(self._git(a, "status", "--porcelain"), r"^UU zusage\.py$", "冲突落在 zusage.py 上，等人解决")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 7\nEXTRA = 1\n"))
        self._git(a, "add", "--", "zusage.py")
        env = dict(os.environ, GIT_EDITOR="true")
        done = subprocess.run(["git", "-C", str(a), "-c", "user.email=t@example.com", "-c", "user.name=T", "rebase", "--continue"],
                              capture_output=True, env=env, creationflags=deploy_hot._NO_WINDOW)
        self.assertEqual(done.returncode, 0, done.stderr.decode("utf-8", "replace"))
        self.assertEqual((a / "zusage.py").read_bytes(), PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 7\nEXTRA = 1\n"))
        code, report, out = self.run_json(a, ["--reason", "a2", "--files", "zusage.py"])
        self.assertEqual(report["outcome"], "FORK_MOVED", out)
        self.assertEqual(self.store()["tasks"][self.task_id(a)]["rev"], active)
        self.assertEqual((self.run / "zusage.py").read_bytes(), self.FULL, "上一版加过的 EXTRA 行没有被残差替换掉")
        self.assertIn("EXTRA = 1", json.dumps(report["recovery"]["unproven"]))

    def test_r05_an_unmoved_fork_still_retires_a_reverted_worktree(self):
        """分叉点没动时，工作树还原到分叉点就是退栈（W08 口径不变）。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 7"))
        code, report, out = self.run_json(a, ["--reason", "a1", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        _write(a, "zusage.py", PY_BASE)
        code, report, out = self.run_json(a, ["--reason", "revert", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertEqual(report["outcome"], "STAGED_OFFLINE", out)   # 内容变了（回到基线）：落盘待启动
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE)


class Hot3UserStateTests(Hot3Fixture):
    """R07／主题引用：撤销只动代码文件；用户此后更新的配置、切换或卸载的主题一律保留，并对账给用户看。"""

    LOCK_A = {"schema": 1, "themeId": "snowtale", "version": "1.5.5", "hostApi": 1, "catalogSequence": 3, "catalogDigest": "c" * 64,
              "packages": [{"id": "snowtale", "version": "1.5.5", "rawSha256": "a" * 64, "rawBytes": 123456}], "digest": "d" * 64}
    LOCK_B = dict(LOCK_A, version = "1.5.6", packages=[{"id": "snowtale", "version": "1.5.6", "rawSha256": "b" * 64, "rawBytes": 123001}], digest="e" * 64)

    def _theme_doc(self, lock, active="snowtale"):
        root = self.base / "raxbox-theme"
        _write(root, "theme-config.json", json.dumps({"schemaVersion": 2, "revision": 3, "activeThemeId": active, "lock": lock,
                                                      "previous": None, "runtime": {"quality": "adaptive"}, "settings": {"snowtale": {"density": 950}}}).encode("utf-8"))
        return root

    def test_rollback_preserves_config_and_theme_changes_the_user_made_after_the_deploy(self):
        self.adopt(self.repo)
        root = self._theme_doc(self.LOCK_A)
        theme = ["--theme-root", str(root)]
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 21"))
        _write(self.run, "config.json", b'{"hot_reload": true, "resident": true}\n')
        code, report, out = self.run_json(a, ["--reason", "a1", "--files", "zusage.py", *theme])
        self.assertEqual(code, 3, out)
        manifest = self.store()
        head = hot3.Store(self.run).read_tx(manifest["head"])
        self.assertEqual(head["userState"]["theme"]["lock"]["digest"], "d" * 64, "生效时记录了主题锁（已验证对象的引用）")
        self.assertEqual(head["userState"]["theme"]["lock"]["packages"][0]["rawSha256"], "a" * 64)
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 22"))
        self.run_json(a, ["--reason", "a2", "--files", "zusage.py", *theme])
        # 用户在此之后更新了配置、切换了主题版本
        _write(self.run, "config.json", b'{"hot_reload": true, "resident": false, "python_path": "/usr/bin/python3"}\n')
        self._theme_doc(self.LOCK_B)
        before = {n: (self.run / n).read_bytes() for n in ("config.json",)}
        theme_before = (root / "theme-config.json").read_bytes()
        code, report, out = self.run_json(a, ["--rollback", "--reason", "rb", *theme])
        self.assertEqual(code, 3, out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 21"), "只回退了代码")
        self.assertEqual((self.run / "config.json").read_bytes(), before["config.json"], "用户更新的配置原样保留")
        self.assertEqual((root / "theme-config.json").read_bytes(), theme_before, "主题存储一个字节都没动")
        user = report["userState"]
        self.assertTrue(user["tracked"] and user["configChangedSinceDeploy"] and user["themeChangedSinceDeploy"], user)
        self.assertEqual(user["action"], "preserved")
        self.assertEqual(user["theme"]["lock"]["version"], "1.5.6", "主题还是用户自己切的那个：不复活旧版本")
        # 用户卸载了主题：撤销后主题仍是卸载态
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 23"))
        self.run_json(a, ["--reason", "a3", "--files", "zusage.py", *theme])
        _write(root, "theme-config.json", json.dumps({"schemaVersion": 2, "revision": 4, "activeThemeId": "builtin.native", "lock": None,
                                                      "previous": None, "runtime": {"quality": "adaptive"}, "settings": {}}).encode("utf-8"))
        code, report, out = self.run_json(a, ["--rollback", "--reason", "rb2", *theme])
        self.assertEqual(json.loads((root / "theme-config.json").read_text(encoding="utf-8"))["activeThemeId"], "builtin.native", "卸载不被撤销复活")
        self.assertTrue(report["userState"]["themeChangedSinceDeploy"])
        self.assertIsNone(report["userState"]["theme"]["lock"])

    def test_status_reports_the_theme_lock_only_when_a_theme_root_is_given(self):
        self.adopt(self.repo)
        code, report, out = self.run_json(self.repo, ["--status"])
        self.assertFalse(report["recovery"]["themeTracked"])
        self.assertIsNone(report["recovery"]["theme"])
        root = self._theme_doc(self.LOCK_A)
        code, report, out = self.run_json(self.repo, ["--status", "--theme-root", str(root)])
        self.assertTrue(report["recovery"]["themeTracked"])
        self.assertEqual(report["recovery"]["theme"]["lock"]["packages"], [{"id": "snowtale", "version": "1.5.5", "rawSha256": "a" * 64}])
        code, report, out = self.run_json(self.repo, ["--status", "--theme-root", str(self.base / "missing")])
        self.assertIsNone(report["recovery"]["theme"], "读不到主题存储不报错，留空")

    def test_config_is_always_tracked_and_the_theme_only_with_a_root(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 31"))
        self.run_json(a, ["--reason", "a1", "--files", "zusage.py"])
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 32"))
        self.run_json(a, ["--reason", "a2", "--files", "zusage.py"])
        _write(self.run, "config.json", b'{"resident": false}\n')   # 部署之间用户改了配置
        code, report, out = self.run_json(a, ["--rollback", "--reason", "rb"])
        user = report["userState"]
        self.assertEqual((user["tracked"], user["configChangedSinceDeploy"], user["themeChangedSinceDeploy"], user["theme"], user["action"]),
                         (True, True, False, None, "preserved"))
        self.assertEqual((self.run / "config.json").read_bytes(), b'{"resident": false}\n')
        # 找不到激活那笔修订的事务（比如修订是接管前就有的）就如实说没跟上，不猜
        manifest = self.store()
        rev = manifest["tasks"][self.task_id(a)]["rev"]
        hot3.Store(self.run).write_json(hot3.Store(self.run).tx_path("tx-" + "0" * 24), {"outcome": "COMMITTED"})   # 无关记录不干扰
        co = coordinator(self.run, tool_dir=self.repo)
        self.assertIsNone(co._tx_for_rev(self.task_id(a), "r" + "0" * 16))


class Hot3CloseoutReviewTests(Hot3Fixture):
    """2026-12-24 合并前的 5 路独立只读审查点出的缺口，逐条钉住（修复都在同一轮）。"""

    TS = b"var TS = 1;\nvar MID = 1;\nvar END = 1;\n"   # 三行：各任务改不同的行
    F_A1 = TS.replace(b"var TS = 1;", b"var TS = 2;")

    def _renderer(self):
        return lambda node, port: (True, [{"url": "http://localhost:51773/index.html", "digest": hot3.disk_digest(self.run / "overlay.js"), "gen": 7}])

    def _commit(self, tree, message, *paths):
        paths = paths or ("turn-stats.js",)
        self._git(tree, "add", "--", *paths)
        self._git(tree, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", message)

    def _seed_id(self, tree, tail):
        """钉死同层任务的先后（topo_order 同层按 taskId 字典序）：预先写好 worktree 私有 gitdir 里的任务 UUID。
        与 _create_uuid 同一写法（独占创建、不跟随符号链接）；已经注册过身份的树在这里直接报错。"""
        git_dir = Path(self._git(tree, "rev-parse", "--absolute-git-dir"))
        task_id = "0" * 31 + tail
        fd = os.open(str(git_dir / hot3.UUID_FILE), os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0), 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(task_id + "\n")
        return task_id

    def _turn(self, *lines):
        return b"".join(line + b"\n" for line in lines)

    def _refused(self, wt, argv):
        """跑 deploy_hot.main 并抓命令行报错的原文（parser.error → SystemExit，文字在 stderr）。"""
        buf = io.StringIO()
        with mock.patch.object(deploy_hot, "ROOT", Path(wt)), contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            with self.assertRaises(SystemExit):
                deploy_hot.main(["--wait", "0", *argv], run_dir=self.run, check=_ok_check,
                                evidence=lambda node, port: (False, "跳过渲染端取证"), pids=lambda: None)
        return buf.getvalue()

    def test_a_a_protocol_deploy_without_a_reason_is_refused_before_anything_is_written(self):
        """活动层上的普通部署与旧路径同一条纪律：不带 --reason、不带 --dry-run → 命令行报错，运行目录、权威清单都不动，
        不开事务；--dry-run 不需要原因，照常只出计划。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 61"))
        manifest_path = self.run / ".main-gen" / "hot3" / "store.json"
        before = manifest_path.read_bytes()
        for argv in ([], ["--files", "zusage.py"], ["--request-id", "req-61"], ["--prune-backups", "--expect-revision", "r" + "0" * 16]):
            with self.subTest(argv=argv):
                self.assertIn("部署必须带 --reason", self._refused(a, argv))
                self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE, "没有写入")
        self.assertEqual(manifest_path.read_bytes(), before, "权威清单不动")
        self.assertEqual(list((self.run / ".main-gen" / "hot3" / "tx").glob("*.json")), [], "没开事务")
        code, report, out = self.run_json(a, ["--dry-run"])
        self.assertEqual((code, report["dry_run"]), (0, True), out)
        self.assertEqual([row["name"] for row in report["recovery"]["willWrite"]], ["zusage.py"], out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE)
        code, report, out = self.run_json(a, ["--reason", "has-reason", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertIn(b"OMEGA = 61", (self.run / "zusage.py").read_bytes())

    def test_a_an_undeclared_order_is_never_guessed_and_a_declared_dependency_pins_it(self):
        """顺序歧义：Q 的分叉点里已经有 P 发布的那一行（主干合过 P），Q 在它上面改；P、Q 互不依赖时谁先谁后内容不同
        （P→Q 得到 Q 的版本，Q→P 撞修改与删除）——不赌顺序：ORDER_AMBIGUOUS、无写入。Q 声明依赖 P 之后先后被拓扑序
        钉死，同一个发布照常做成。
        排布是刻意刁难检测的：Q 另外声明依赖一棵只改别的文件的树 OUT（排先后时依赖要裁剪到改了这个文件的任务上，
        不能被组外依赖卡死）；改了这个文件的树里敏感的一对（P、Q）不排在最前面，后面还跟着一棵各改一行的树——
        这个规模的先后全部穷举。"""
        self.adopt(self.repo)
        p = self.wt("wt-p")
        p_id = self._seed_id(p, "2")
        with_p = self._turn(b"var TS = 1;", b"var MID = 1;", b"var END = 1;", b"var P = 1;")
        _write(p, "turn-stats.js", with_p)
        code, report, out = self.run_json(p, ["--reason", "p1", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        _write(self.repo, "turn-stats.js", with_p)   # 主干把 P 的那一行合了进去
        self._commit(self.repo, "main gets p")
        out_tree = self.wt("wt-out")                  # 只改 zusage.py，不碰 turn-stats.js
        _write(out_tree, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 7"))
        code, report, out = self.run_json(out_tree, ["--reason", "out1", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        q = self.wt("wt-q")                           # Q 从新主干分叉：分叉点里已经有 P 那一行
        q_id = self._seed_id(q, "3")
        _write(q, "turn-stats.js", with_p.replace(b"var P = 1;", b"var P = 2;"))
        code, report, out = self.run_json(q, ["--reason", "q1", "--depends", "wt-out", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        neutral = []   # 另外两棵树各改一行（跟谁都合得拢）；第一棵的任务号排在 P、Q 前面
        for tail, old, new in (("1", b"var TS = 1;", b"var TS = 7;"), ("4", b"var END = 1;", b"var END = 7;")):
            tree = self.wt("wt-n" + tail)
            self._seed_id(tree, tail)
            _write(tree, "turn-stats.js", with_p.replace(old, new))
            neutral.append(tree)
        before = self.store()
        code, report, out = self.run_json(neutral[0], ["--reason", "n1", "--files", "turn-stats.js"])
        self.assertEqual((code, report["outcome"]), (1, "CONFLICT"), out)
        row = report["detail"]["conflicts"][0]
        self.assertEqual((row["kind"], row["file"], row["unit"]), ("ORDER_AMBIGUOUS", "turn-stats.js", "turn-stats.js"), out)
        self.assertEqual(sorted(row["members"]), sorted([p_id, q_id, self.task_id(neutral[0])]), "改了这个文件的任务都点名")
        self.assertIn("--depends", report["advice"], out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), with_p.replace(b"var P = 1;", b"var P = 2;"), "没有写入")
        after = self.store()
        self.assertEqual((after["generation"], sorted(after["composition"]["tasks"])),
                         (before["generation"], sorted([p_id, q_id, self.task_id(out_tree)])))
        # Q 声明依赖先发布的 P：先后由拓扑序钉死，这一对不再交换
        code, report, out = self.run_json(q, ["--reason", "q2", "--depends", "wt-out", "--depends", "wt-p", "--files", "turn-stats.js"])
        self.assertEqual((code, report["outcome"]), (0, "EQUIVALENT"), out)   # 组合字节没变，只多了依赖声明
        store = hot3.Store(self.run)
        self.assertEqual(sorted(store.read_rev(q_id, self.store()["tasks"][q_id]["rev"])["depends"]),
                         sorted([p_id, self.task_id(out_tree)]), "依赖记进了修订")
        for tree in neutral:
            code, report, out = self.run_json(tree, ["--reason", "n", "--files", "turn-stats.js"])
            self.assertEqual(code, 3, out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(),
                         self._turn(b"var TS = 7;", b"var MID = 1;", b"var END = 7;", b"var P = 2;"))

    def test_a_swapping_a_pair_never_breaks_declared_dependencies(self):
        """_flipped_order：让 b 排到 a 前面的那个先后不破坏任何依赖；b 直接或经传递依赖 a 时做不到（这样的对不参与交换）。"""
        tasks = ["t1", "t2", "t3", "t4"]
        deps = {"t1": set(), "t2": {"t1"}, "t3": set(), "t4": {"t2", "t3"}}
        self.assertEqual(hot3._flipped_order(tasks, deps, "t3", "t1"), ["t3", "t1", "t2", "t4"])
        self.assertIsNone(hot3._flipped_order(tasks, deps, "t2", "t1"), "直接依赖")
        self.assertIsNone(hot3._flipped_order(tasks, deps, "t4", "t1"), "经传递依赖")
        deps = {"t1": set(), "t2": set(), "t3": {"t1"}, "t4": set()}
        self.assertEqual(hot3._flipped_order(tasks, deps, "t4", "t1"), ["t4", "t2", "t1", "t3"])

    def test_a_a_declared_dependency_is_not_reported_as_an_ambiguous_order(self):
        """B 建在 A 的改动之上（分叉点里有 A 那一行，又改了同一行）并声明依赖 A，C 改另一行。只存在与依赖一致的先后，
        内容唯一——不能因为「倒过来重放会撞」就报 ORDER_AMBIGUOUS 把合法发布挡掉。依赖经一个不改这个文件的 Z 传递
        （B 依赖 Z、Z 依赖 A）时同样：先看全部任务算出的依赖先后，再决定这一对换不换。"""
        self.adopt(self.repo)
        a, z = self.wt("wt-a"), self.wt("wt-z")   # Z 只改 zusage.py，不碰 turn-stats.js
        self._seed_id(a, "1")
        _write(a, "turn-stats.js", self.F_A1)
        code, report, out = self.run_json(a, ["--reason", "a1", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        _write(z, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 7"))
        code, report, out = self.run_json(z, ["--reason", "z1", "--depends", "wt-a", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        _write(self.repo, "turn-stats.js", self.F_A1)
        self._commit(self.repo, "main gets a")
        c, b = self.wt("wt-c"), self.wt("wt-b")
        self._seed_id(c, "2")
        self._seed_id(b, "3")
        _write(c, "turn-stats.js", self.F_A1.replace(b"var END = 1;", b"var END = 2;"))
        code, report, out = self.run_json(c, ["--reason", "c1", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        _write(b, "turn-stats.js", self.F_A1.replace(b"var TS = 2;", b"var TS = 3;"))
        code, report, out = self.run_json(b, ["--reason", "b1", "--depends", "wt-z", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), self._turn(b"var TS = 3;", b"var MID = 1;", b"var END = 2;"))
        self.assertIn(b"OMEGA = 7", (self.run / "zusage.py").read_bytes(), "Z 的贡献也在")

    def test_a_the_order_check_agrees_with_enumerating_every_possible_order(self):
        """顺序歧义检测对拍穷举（给 _apply_delta 打桩，不跑真合并）：随机依赖图（含「不改这个文件」的任务、经它传递的依赖、
        任务号字典序与依赖无关）、随机指定哪些任务对「谁排在谁前面就撞」、哪些任务会撤掉另一个任务的贡献，检测的结论
        必须与「枚举全部与依赖一致的先后、看结果是否不止一种」完全相同——不漏报、不误报。早先的版本重放过一次就停
        （第二次重放之后把余下的任务对全跳过），靠这种对拍才抓得住。"""
        import itertools
        import random
        rng = random.Random(20261224)
        compared = ambiguous = 0
        for _trial in range(1500):
            ids = ["t%d" % k for k in range(rng.randint(2, 6))]
            rng.shuffle(ids)
            deps = {t: {u for u in ids[:i] if rng.random() < 0.2} for i, t in enumerate(ids)}
            touching = [t for t in ids if rng.random() < 0.8]
            clashes = {(x, y) for x in touching for y in touching if x != y and rng.random() < 0.12}   # x 已落、y 再落就撞
            reverts = {t: rng.choice([u for u in touching if u != t]) for t in touching
                       if len(touching) > 1 and rng.random() < 0.25}                                  # t 落下时撤掉谁的贡献
            revs = {t: {"rev": "r", "depends": {d: "r" for d in deps[t]}, "delta": {"f": {}} if t in touching else {"g": {}},
                    "products": {}} for t in ids}
            ordered = [(t, revs[t]) for t in hot3.topo_order(revs)]

            def step(done, marks, task_id):   # 落下一个任务：撞了返回 None，否则返回这一刻的贡献集合
                if any(x in done for (x, y) in clashes if y == task_id):
                    return None
                done.add(task_id)
                marks.discard(reverts.get(task_id))
                marks.add(task_id)
                return frozenset(marks)

            def result(seq):
                done, marks, out = set(), set(), frozenset()
                for task_id in seq:
                    out = step(done, marks, task_id)
                    if out is None:
                        return None
                return out

            before = {}
            for t in ids:   # 直接与经传递依赖的全部任务
                seen, stack = set(), list(deps[t])
                while stack:
                    d = stack.pop()
                    if d not in seen:
                        seen.add(d)
                        stack.extend(deps[d])
                before[t] = seen
            if len(touching) < 2 or result([t for t, _r in ordered if t in touching]) is None:
                continue   # 少于两个任务，或拓扑序自己就撞（compose 先按 MODIFY_vs_MODIFY 拒了，走不到这一步）
            every = set()
            for seq in itertools.permutations(touching):
                rank = {t: i for i, t in enumerate(seq)}
                if all(rank[d] < rank[t] for t in seq for d in before[t] if d in rank):
                    every.add(result(seq))
            expected = len(every) > 1
            ambiguous += expected

            def fake_apply(_host, _store, files, task_id, _rev, conflicts, _merged):
                row = files["f"]
                out = step(row["done"], row["marks"], task_id)
                if out is None:
                    conflicts.append({"kind": "MODIFY_vs_MODIFY"})
                    return
                row["bytes"] = " ".join(sorted(out)).encode()

            baseline = {"files": {"f": {"kind": "plain"}}}
            with mock.patch.object(hot3, "_apply_delta", fake_apply), mock.patch.object(hot3, "_baseline_entry", lambda *_a: {
                    "kind": "plain", "members": [], "bytes": b"", "done": set(), "marks": set()}):
                found = hot3._ambiguous_units(None, None, baseline, ordered, {"f"})
            self.assertEqual(bool(found), expected, (ids, deps, touching, sorted(clashes), reverts, sorted(map(str, every)), found))
            compared += 1
        self.assertGreaterEqual(compared, 500, "对拍过的图要够多")
        self.assertGreaterEqual(ambiguous, 250, "样本里要有足够多真歧义的图")

    def _order_check(self, ids, deps, reverts, clashes):
        """给 _apply_delta 打桩跑一次顺序歧义检测：每个任务落下自己的标记（或撤掉 reverts 指定的那个），clashes 里的
        (x, y) 表示 x 已落、y 再落就撞。返回 (是否判为顺序歧义, 重放过的先后列表)。"""
        revs = {t: {"rev": "r", "depends": {d: "r" for d in deps[t]}, "delta": {"f": {}}, "products": {}} for t in ids}
        ordered = [(t, revs[t]) for t in hot3.topo_order(revs)]
        replays = []

        def step(done, marks, task_id):
            if any(x in done for (x, y) in clashes if y == task_id):
                return None
            done.add(task_id)
            marks.discard(reverts.get(task_id))
            marks.add(task_id)
            return frozenset(marks)

        def fake_apply(_host, _store, files, task_id, _rev, conflicts, _merged):
            row = files["f"]
            if not row["order"]:
                replays.append(row["order"])
            out = step(row["done"], row["marks"], task_id)
            if out is None:
                conflicts.append({"kind": "MODIFY_vs_MODIFY"})
                return
            row["order"].append(task_id)
            row["bytes"] = " ".join(sorted(out)).encode()

        baseline = {"files": {"f": {"kind": "plain"}}}
        fresh = lambda *_a: {"kind": "plain", "members": [], "bytes": b"", "done": set(), "marks": set(), "order": []}
        with mock.patch.object(hot3, "_apply_delta", fake_apply), mock.patch.object(hot3, "_baseline_entry", fresh):
            found = hot3._ambiguous_units(None, None, baseline, ordered, {"f"})
        return bool(found), replays

    def test_a_with_too_many_orders_to_enumerate_every_pair_is_still_swapped(self):
        """任务多到穷举不完（5 个互不依赖的任务有 120 种先后，超过上限）时退一步按对交换：第一对换过之后内容相同，不能
        就此停手——要接着换下一对，直到发现分歧或者每一对都换过；重放次数不超过上限。"""
        ids = ["t%d" % k for k in range(5)]
        no_deps = {t: set() for t in ids}
        self.assertGreater(len(hot3._consistent_orders(ids, no_deps, hot3.AMBIGUOUS_REPLAY_CAP + 1)), hot3.AMBIGUOUS_REPLAY_CAP,
                           "前提：这个规模的先后穷举不完，走的是按对交换")
        # t4 撤掉 t3 的贡献：拓扑序里 t3 在 t4 前（撤得掉），t4 排到 t3 前（撤不掉）内容就不同；排在前面几对换过之后内容相同
        found, replays = self._order_check(ids, no_deps, {"t4": "t3"}, set())
        self.assertTrue(found, "换到后面那一对才发现分歧")
        self.assertGreaterEqual(len(replays), 3, "第一对换过之后没有停手：%r" % (replays,))
        self.assertLessEqual(len(replays), hot3.AMBIGUOUS_REPLAY_CAP)
        found, replays = self._order_check(ids, no_deps, {}, set())   # 谁跟谁都不相关：怎么排都一样
        self.assertFalse(found)
        # 拓扑序一次，再把每一对互不依赖的任务换到：每换一个任务，它前面那些对都跟着换过，所以恰好 5 次
        self.assertEqual(replays, [["t0", "t1", "t2", "t3", "t4"], ["t1", "t2", "t3", "t4", "t0"], ["t2", "t0", "t3", "t4", "t1"],
                                  ["t3", "t0", "t1", "t4", "t2"], ["t4", "t0", "t1", "t2", "t3"]])
        found, _replays = self._order_check(ids, no_deps, {}, {("t4", "t0")})   # t4 排在 t0 前面就撞
        self.assertTrue(found)
        # 同一个「t4 排在 t0 前面就撞」，但 t4 声明依赖 t0：先后已被钉死、怎么排都不撞——交换时不许把这对换位置
        dep = {t: set() for t in ids}
        dep["t4"] = {"t0"}
        self.assertGreater(len(hot3._consistent_orders(ids, dep, hot3.AMBIGUOUS_REPLAY_CAP + 1)), hot3.AMBIGUOUS_REPLAY_CAP)
        found, _replays = self._order_check(ids, dep, {}, {("t4", "t0")})
        self.assertFalse(found, "有依赖先后的任务对被换了位置")
        # 穷举得完的规模一律全放：两个任务联手才出现的先后敏感也抓得到（3 个任务 6 种先后；恰好 24 种的边界也走穷举档）
        three = ids[:3]
        found, replays = self._order_check(three, {t: set() for t in three}, {"t2": "t0"}, set())
        self.assertTrue(found)
        self.assertEqual(len(replays), 6, "6 种先后全部重放")
        four = ids[:4]
        found, replays = self._order_check(four, {t: set() for t in four}, {"t3": "t2"}, set())
        self.assertTrue(found)
        self.assertEqual(len(replays), hot3.AMBIGUOUS_REPLAY_CAP, "恰好 24 种先后：全部重放")
        # 任务再多，重放次数也不超过上限
        many = ["t%02d" % k for k in range(hot3.AMBIGUOUS_REPLAY_CAP + 1)]
        found, replays = self._order_check(many, {t: set() for t in many}, {}, set())
        self.assertFalse(found)
        self.assertEqual(len(replays), hot3.AMBIGUOUS_REPLAY_CAP)

    def test_b_recover_names_a_pending_transaction_whose_log_is_missing_and_rewrites_nothing(self):
        """未决表里挂着一条、事务日志却不在（被手工清掉、盘坏）：干跑与真跑都不崩、不自动改写，如实报「需恢复」并点名，
        权威清单与盘上字节原样。"""
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        manifest = store.load()
        ghost = "tx-" + "a" * 24
        manifest["pending"] = [ghost]
        store.save(manifest)
        before = store.manifest_path.read_bytes()
        for argv in (["--recover", "--dry-run"], ["--recover"]):
            with self.subTest(argv=argv):
                code, report, out = self.run_json(self.repo, argv)
                self.assertEqual((code, report["outcome"]), (1, "RECOVERY_REQUIRED"), out)
                self.assertIn(ghost, report["message"], out)
                self.assertEqual(report["recovery"]["txs"], [{"tx": ghost, "action": "none", "why": "事务日志缺失，没有自动改写"}], out)
                self.assertEqual(report["recovery"]["pending"], [ghost], out)
                self.assertEqual(store.manifest_path.read_bytes(), before, "没有自动改写")

    def test_b_recover_says_whether_it_took_over_or_finished_from_the_state_before_it_moved(self):
        """报告里的「接管」还是「收尾」按推进之前的状态说：所有者已不在的未决事务被接管推到终态之后，日志里也有了结局，
        行动仍记 takeover（不是推进完才回头看日志、把接管说成收尾）；终态已落、只差权威清单跟上的才记 finish。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(self.run, ".main-gen/evidence.json", json.dumps({
            "schema": 1, "abi": 1, "runtimeInstanceId": "inst-sub", "identity": {"pid": os.getpid(), "startedAt": 1},
            "state": "ACTIVE", "groups": {}}).encode("utf-8"))
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 43"))
        code, out = self.cli(a, "--reason", "crash", "--files", "zusage.py", fault={"activate:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        tx_id = self.store()["pending"][0]
        self.assertIsNone(hot3.Store(self.run).read_tx(tx_id)["outcome"])
        code, report, out = self.run_json(self.repo, ["--recover", "--dry-run"])
        self.assertEqual(report["recovery"]["txs"][0], {"tx": tx_id, "action": "takeover", "plan": "commit"}, out)
        code, report, out = self.run_json(self.repo, ["--recover"])
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
        self.assertEqual(report["recovery"]["txs"], [{"tx": tx_id, "action": "takeover", "outcome": "COMMITTED"}], out)
        self.assertEqual(self.store()["pending"], [])
        # 终态已落、权威清单没跟上（提交两步之间被杀）：只差收尾
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 44"))
        code, out = self.cli(a, "--reason", "crash", "--files", "zusage.py", fault={"commit:between": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        tx_id = self.store()["pending"][0]
        self.assertEqual(hot3.Store(self.run).read_tx(tx_id)["outcome"], "COMMITTED")
        code, report, out = self.run_json(self.repo, ["--recover"])
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
        self.assertEqual(report["recovery"]["txs"], [{"tx": tx_id, "action": "finish", "outcome": "COMMITTED"}], out)
        # 所有者已不在、写入做了一半（没到激活）：接管后按前镜像补偿——推进完日志里也有了结局，行动仍是接管，不是收尾
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 45"))
        code, out = self.cli(a, "--reason", "crash", "--files", "zusage.py", fault={"write:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        tx_id = self.store()["pending"][0]
        self.assertIn(b"OMEGA = 45", (self.run / "zusage.py").read_bytes(), "崩溃前已经落盘")
        code, report, out = self.run_json(self.repo, ["--recover"])
        self.assertEqual((code, report["outcome"]), (1, "ROLLED_BACK"), out)
        self.assertEqual(report["recovery"]["txs"], [{"tx": tx_id, "action": "takeover", "outcome": "ROLLED_BACK"}], out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 44"), "回到上一代")

    def test_b_a_busy_sync_lock_aborts_before_any_write_and_leaves_no_pending_transaction(self):
        """拿不到 plugin-runtime.lock（整包可信同步正占着）：一个字节都不写、不发就绪清单，结局 PENDING_TX；作废的事务从
        权威清单的未决表里摘掉（否则下一次部署会被一个早已作废的事务卡成要恢复）。锁空出来后同一发布照常做成。"""
        self.adopt(self.repo)
        wt = self.wt("wt-sync-busy")
        _write(wt, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 47"))
        before = self.store()
        real_lock = hot3.file_lock
        asked = []

        def lock(path, *args, **kwargs):
            if str(path).endswith("plugin-runtime.lock"):
                asked.append(str(path))
                raise hot3.FileLockBusy(str(path))
            return real_lock(path, *args, **kwargs)
        with mock.patch.object(hot3, "file_lock", lock):
            code, report, out = self.run_json(wt, ["--reason", "sync-busy", "--files", "overlay.js"], renderer=self._renderer())
        self.assertTrue(asked, "确实走到了取同步锁那一步")
        self.assertEqual((code, report["outcome"]), (1, "PENDING_TX"), out)
        self.assertIn("运行目录正被整包可信同步占用", report["message"], out)
        self.assertIn("没有写入任何文件", report["message"], out)
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.overlay, "一个字节都没写")
        self.assertEqual(self.sup.published, [], "没发就绪清单")
        after = self.store()
        self.assertEqual((after["generation"], after["pending"]), (before["generation"], []), "代次不动；作废的事务从未决表里摘掉")
        tx = hot3.Store(self.run).read_tx(report["detail"]["tx"])
        self.assertEqual((tx["outcome"], tx["aborted"], tx["writes"]), ("ROLLED_BACK", "runtime sync lock busy", []), out)
        code, report, out = self.run_json(wt, ["--reason", "sync-free", "--files", "overlay.js"], renderer=self._renderer())
        self.assertIn(code, (0, 3), out)
        self.assertIn(b"var B = 47", (self.run / "overlay.js").read_bytes())
        self.assertEqual(self.store()["pending"], [])

    def test_b_only_a_live_foreign_owner_is_waited_for_outside_the_lock(self):
        """锁外等待只认「别的会话、且所有者进程还在」的在途事务：活着的等一拍（0.5 秒）再按新读到的清单继续；进程不在的、
        本会话自己的、没有等待窗（--wait 0）的都不等，原样交给锁内的未决闸。"""
        self.adopt(self.repo)
        co = coordinator(self.run, tool_dir=self.repo, wait=3, evidence=lambda n, p: (False, "x"), pids=lambda: None)
        gone = subprocess.Popen([sys.executable, "-c", "pass"])
        gone.wait()   # 一个确定已经退出的进程
        owners = {"live-foreign": {"pid": os.getpid(), "nonce": "other-session", "startedAt": hot3._process_started(os.getpid())},
                  "dead": {"pid": gone.pid, "nonce": "other-session", "startedAt": None},
                  "same-session": hot3.session_id()}
        for label, owner in owners.items():
            with self.subTest(owner=label):
                for wait in (3, 0):
                    co.wait = wait
                    pending = {"pending": ["tx-" + "b" * 24]}
                    store = mock.Mock()
                    store.load.side_effect = [{"pending": []}]   # 等一拍之后重新读到的：在途事务已到终态
                    store.read_tx.return_value = {"txId": "tx-" + "b" * 24, "owner": owner}
                    sleeps = []
                    with mock.patch.object(hot3.time, "sleep", lambda seconds: sleeps.append(seconds)):
                        out = co._await_foreign(store, pending, time.time() + 3)
                    if (label, wait) == ("live-foreign", 3):
                        self.assertEqual(sleeps, [0.5], "所有者还在：放掉锁，在锁外等一拍再看")
                        self.assertEqual(out, {"pending": []}, "按重新读到的清单继续")
                    else:
                        self.assertEqual(sleeps, [], "不等：交给锁内的未决闸")
                        self.assertIs(out, pending)
        co.wait = 3   # 等待窗已过：活着的所有者也不在锁外等
        pending = {"pending": ["tx-" + "b" * 24]}
        store = mock.Mock()
        store.read_tx.return_value = {"txId": "tx-" + "b" * 24, "owner": owners["live-foreign"]}
        sleeps = []
        with mock.patch.object(hot3.time, "sleep", lambda seconds: sleeps.append(seconds)):
            out = co._await_foreign(store, pending, time.time() - 1)
        self.assertEqual((sleeps, out), ([], pending))


class _ns:
    def __init__(self, **kw):
        self.__dict__.update(kw)


if __name__ == "__main__":
    unittest.main()
