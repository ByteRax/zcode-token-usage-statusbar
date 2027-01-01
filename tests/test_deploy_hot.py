# -*- coding: utf-8 -*-
"""scripts/deploy_hot.py 的行为测试：全部在临时目录里用替身完成，不碰真实运行目录、不起取证进程。
主进程业务域（H4）：整组写入 → 发布就绪清单 → 等监督核证据；证据用 _read_gen_evidence 的替身按盘上真实清单构造。

契约见 specs/dev-loop-speed.md「选择性部署」：相同跳过、领先拒写、写前比对不一致就停、
语法检查失败运行文件不动且不留备份、只读目标判受阻、替换被拒有界重试后如实报告、--node 接进语法
预检、冷文件拒收、没有 --reason 不部署。
"""
import contextlib
import hashlib
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module, real_node  # noqa: E402

deploy_hot = load_module("deploy_hot_under_test", ROOT / "scripts" / "deploy_hot.py")

BASE = b"console.log('base');\n"
NEW = b"console.log('new');\n"
FOREIGN = b"console.log('written by someone else');\n"
PAGE = "/Applications/ZCode.app/Contents/index.html"


def _ok_check(path, name, node="node"):
    return True, ""


def _write(root, name, data):
    (root / name).write_bytes(data)
    return root / name


def _forget_deploy_lock(run_dir):
    """用例的临时运行目录随夹具销毁，它的部署锁文件一并带走：工具按设计不删锁文件（flock 语义），
    否则每条经过 main() 的用例都会在系统临时目录留下一个零字节文件。"""
    Path(deploy_hot.deploy_lock_path(run_dir)).unlink(missing_ok=True)


def _stub_verified_candidate(name, data, work_dir, verify_original=None):
    """合成夹具桩（2.2 §9 状态模型）：无分片的临时工作树里六产物按「已完整验证」放行并登记写盘门。
    2.2 收紧后无分片的六产物部署会被真验证器按 §9.2 阻断（派生失败=BLOCKED），机械语义用例
    （备份/竞态/只读/闭包）不关心转换验证，用这条桩绕开；六产物验证本身由
    DeployHotParallelUnionTests 的真分片＋真 acorn 夹具与 DeployHotVerifyStateTests 全链覆盖。"""
    if name not in deploy_hot._VERIFY_PRODUCTS or data is None:
        return deploy_hot.NOT_APPLICABLE, ""
    deploy_hot._mark_install_ready(name, data, deploy_hot._verifier_fingerprint())
    return deploy_hot.VERIFIED_TRANSFORM, ""


def _patch_stub_verified(case):
    """把候选验证换成夹具桩（随用例自动还原）。"""
    patch = mock.patch.object(deploy_hot, "_verify_bundle_candidate", _stub_verified_candidate)
    patch.start()
    case.addCleanup(patch.stop)


class DeployHotPlanTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.work, self.run = Path(self._tmp.name) / "work", Path(self._tmp.name) / "run"
        self.work.mkdir()
        self.run.mkdir()
        _patch_stub_verified(self)   # 夹具无分片：六产物验证由真分片夹具覆盖，这里只测规划语义

    def _plan(self, names, baselines):
        return {step["name"]: step["action"]
                for step in deploy_hot.make_plan(names, self.work, self.run, lambda name: baselines.get(name, []))}

    def test_same_deploy_protected_cold_missing(self):
        _write(self.work, "overlay.js", NEW)
        _write(self.run, "overlay.js", BASE)
        _write(self.work, "turn-stats.js", b"a\n")
        _write(self.run, "turn-stats.js", b"a\n")
        _write(self.work, "zusage.py", b"x = 1\n")
        _write(self.run, "zusage.py", FOREIGN)
        actions = self._plan(["overlay.js", "turn-stats.js", "zusage.py", "inject-main.cjs", "sysmon-client.cjs"],
                             {"overlay.js": [BASE], "zusage.py": [b"old base\n"]})
        self.assertEqual(actions, {"overlay.js": "deploy", "turn-stats.js": "same", "zusage.py": "protected",
                                   "inject-main.cjs": "cold", "sysmon-client.cjs": "missing"})

    def test_file_missing_in_runtime_is_a_deploy(self):
        _write(self.work, "sysmon-client.cjs", NEW)
        self.assertEqual(self._plan(["sysmon-client.cjs"], {})["sysmon-client.cjs"], "deploy")

    def test_runtime_matching_any_baseline_is_deployable(self):
        _write(self.work, "zusage.py", NEW)
        _write(self.run, "zusage.py", BASE)
        baselines = {"zusage.py": [None, b"unrelated\n", BASE]}
        self.assertEqual(self._plan(["zusage.py"], baselines)["zusage.py"], "deploy")

    def test_describe_names_the_blocked_reason(self):
        text = deploy_hot.describe({"name": "zusage.py", "action": "protected"})
        self.assertIn("受保护", text)
        self.assertIn("zusage.py", text)
        self.assertIn("冷文件", deploy_hot.describe({"name": "inject-main.cjs", "action": "cold"}))


    def test_union_original_is_used_even_when_peers_empty(self):
        # 红队一轮 F2：peers 为空的 union（如 evolve_to_main 演进合并）origin 记 own，
        # step 携带的合并快照原文必须被用于验证，不能因 origin 标签被丢掉、错拿本树派生原文造成假阻断。
        captured = {}

        def spy(name, data, work_dir, verify_original=deploy_hot._UNSET):
            captured["verify_original"] = verify_original
            return _stub_verified_candidate(name, data, work_dir, verify_original)

        _write(self.work, "overlay.js", FOREIGN)
        _write(self.run, "overlay.js", NEW)
        with mock.patch.object(deploy_hot, "plan_union_merge",
                               return_value={"status": "union", "bytes": NEW, "peers": [],
                                             "verify_original": b"merged-snapshot-original"}), \
                mock.patch.object(deploy_hot, "_verify_bundle_candidate", spy):
            actions = self._plan(["overlay.js"], {"overlay.js": [b"unrelated-baseline"]})
        self.assertEqual(actions["overlay.js"], "deploy")
        self.assertEqual(captured["verify_original"], b"merged-snapshot-original",
                         "peers 为空的 union 原文不得被 origin=own 标签吞掉（红队一轮 F2）")


class DeployHotInstallTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.run = Path(self._tmp.name)
        self.target = _write(self.run, "overlay.js", BASE)
        # 目标 mtime 设在「未来」：os.replace 的天然 mtime（现在）必然不大于它，
        # 只有 install_file 的「mtime 未前进就 utime 强推」守卫能让断言为真——
        # 变异审查（M6）证明设在过去时该守卫删掉测试照样绿（replace 天然拿到当前时间）。
        self.old_mtime = time.time() + 3600
        os.utime(self.target, (self.old_mtime, self.old_mtime))

    def _step(self, work=NEW, run=BASE, name="overlay.js"):
        deploy_hot._mark_install_ready(name, work, deploy_hot._verifier_fingerprint())   # §12 写盘门预登记：这组用例测备份/竞态语义
        return {"name": name, "action": "deploy", "work": work, "run": run}

    def _leftovers(self):
        return sorted(p.name for p in self.run.iterdir())

    def test_ok_deploys_backs_up_keeps_mode_and_advances_mtime(self):
        self.target.chmod(0o600)
        state, detail = deploy_hot.install_file(self._step(), self.run, "issue-1", "20261126-120000", _ok_check)
        self.assertEqual(state, "ok")
        self.assertIn(".pre-issue-1-20261126-120000-overlay.js", detail)
        self.assertEqual(self.target.read_bytes(), NEW)
        self.assertEqual((self.run / ".pre-issue-1-20261126-120000-overlay.js").read_bytes(), BASE)
        if os.name == "posix":
            self.assertEqual(stat.S_IMODE(self.target.stat().st_mode), 0o600, "保留原权限位")
        else:
            # Windows 没有 POSIX 权限位（可写文件的 st_mode 恒为 0o666）；这里守的是「没有把文件变成只读」
            self.assertTrue(os.access(self.target, os.W_OK), "部署后运行文件必须可写")
        self.assertGreater(self.target.stat().st_mtime, self.old_mtime,
                           "mtime 必须前进（旧值在未来，只有守卫的 utime 强推能做到），热重载按它轮询")
        self.assertEqual(self._leftovers(), [".pre-issue-1-20261126-120000-overlay.js", "overlay.js"], "不留临时文件")

    def test_syntax_failure_leaves_the_runtime_file_untouched_and_no_backup(self):
        state, detail = deploy_hot.install_file(self._step(), self.run, "issue-1", "20261126-120000",
                                                lambda path, name, node="node": (False, "SyntaxError: boom"))
        self.assertEqual((state, detail), ("syntax", "SyntaxError: boom"))
        self.assertEqual(self.target.read_bytes(), BASE)
        self.assertEqual(self._leftovers(), ["overlay.js"], "失败的部署既不留临时文件，也不留备份")

    def test_locked_target_is_reported_and_keeps_the_file(self):
        def denied(source, target):
            raise PermissionError(5, "拒绝访问", str(target))
        with mock.patch.object(deploy_hot, "_replace_retrying", denied):
            state, detail = deploy_hot.install_file(self._step(), self.run, "issue-1", "20261126-120000", _ok_check)
        self.assertEqual(state, "locked")
        self.assertIn("被占用", detail)
        self.assertEqual(self.target.read_bytes(), BASE)
        self.assertEqual(self._leftovers(), ["overlay.js"], "替换被拒时备份和临时文件都要清掉")

    def _install_readonly(self):
        """在只读目标上部署。root 对只读文件仍有写权限（os.access 恒真），所以把可写判定替身成「只有它不可写」，
        让这条断言在 root 的 CI 容器里也照跑，而不是整例跳过。"""
        with mock.patch.object(deploy_hot.os, "access", lambda p, mode, t=str(self.target): str(p) != t):
            return deploy_hot.install_file(self._step(), self.run, "issue-1", "20261126-120000", _ok_check)

    def test_readonly_runtime_file_is_blocked_and_left_alone(self):
        self.target.chmod(0o444)
        self.addCleanup(self.target.chmod, 0o644)   # 只读文件会让临时目录清不掉
        state, detail = self._install_readonly()
        self.assertEqual(state, "readonly")
        self.assertEqual(self.target.read_bytes(), BASE)
        self.assertEqual(self._leftovers(), ["overlay.js"])

    def test_concurrent_rewrite_between_plan_and_write_stops_the_deploy(self):
        def racing_check(path, name, node="node"):
            _write(self.run, "overlay.js", FOREIGN)   # 甄别之后、写入之前，别处改写了运行文件
            return True, ""
        state, detail = deploy_hot.install_file(self._step(), self.run, "issue-1", "20261126-120000", racing_check)
        self.assertEqual(state, "race")
        self.assertEqual(self.target.read_bytes(), FOREIGN, "不覆盖别处刚写入的内容")
        self.assertFalse(any(name.startswith(".overlay.js.") for name in self._leftovers()))

    def test_a_rewrite_during_the_backup_stops_the_deploy(self):
        # 备份刚写完、目标就被别处改写：留下的备份不是甄别过的基线，不能拿它去换
        real_copy = shutil.copy2

        def copy_then_race(src, dst, *args, **kwargs):
            real_copy(src, dst, *args, **kwargs)
            _write(self.run, "overlay.js", FOREIGN)
        with mock.patch.object(deploy_hot.shutil, "copy2", copy_then_race):
            state, detail = deploy_hot.install_file(self._step(), self.run, "issue-1", "20261126-120000", _ok_check)
        self.assertEqual(state, "race")
        self.assertEqual(self.target.read_bytes(), FOREIGN)
        self.assertEqual(self._leftovers(), ["overlay.js"], "备份与临时文件都不留")

    def test_third_party_write_after_replace_wins_over_rollback(self):
        # 2.3-F03：替换成功后、回读前第三方写入 X → 绝不用备份覆盖 X（无法证明目标归属），
        # 报 rollback_conflict 保留现场，备份保留作人工恢复源
        real_replace = deploy_hot._replace_retrying

        def replace_then_foreign(tmp, target):
            real_replace(tmp, target)
            target.write_bytes(FOREIGN)   # 第三方刚写入的新内容

        with mock.patch.object(deploy_hot, "_replace_retrying", replace_then_foreign):
            state, detail = deploy_hot.install_file(self._step(), self.run, "issue-1", "20261126-120000",
                                                    _ok_check)
        self.assertEqual(state, "verify")
        self.assertIn("rollback_conflict", detail)
        self.assertEqual(self.target.read_bytes(), FOREIGN, "第三方写入保留，不被备份覆盖")
        self.assertEqual(len(list(self.run.glob(".pre-issue-1-*-overlay.js"))), 1,
                         "备份保留在场，供人工恢复")

    def test_readback_transient_anomaly_second_read_ok(self):
        # 2.3-F03：回读不一致但二读与部署字节一致（读回瞬时异常）→ 按 ok 收口，不回滚不覆盖
        real_replace = deploy_hot._replace_retrying
        real_read = deploy_hot.read_bytes
        counter = {"n": 0}

        def replace_then_glitch(tmp, target):
            real_replace(tmp, target)   # 替换正常，盘上是我方字节

        def flaky_read(path):
            data = real_read(path)
            if Path(path) == self.target:
                counter["n"] += 1
                if counter["n"] == 3:   # race 检查、备份期复核之后的最终回读：注入一次坏读
                    return data + b"\x00garbage"
            return data

        with mock.patch.object(deploy_hot, "_replace_retrying", replace_then_glitch), \
                mock.patch.object(deploy_hot, "read_bytes", flaky_read):
            state, detail = deploy_hot.install_file(self._step(), self.run, "issue-1", "20261126-120000",
                                                    _ok_check)
        self.assertEqual(state, "ok", detail)
        self.assertEqual(self.target.read_bytes(), NEW, "部署字节完好在盘")

    def test_readback_sees_expected_reports_rolled_back(self):
        # 2.3-F03：替换未生效（运行文件已是先前的原字节）→ 显式 rolled_back，不做无意义恢复写
        with mock.patch.object(deploy_hot, "_replace_retrying", lambda tmp, target: None):
            state, detail = deploy_hot.install_file(self._step(), self.run, "issue-1", "20261126-120000",
                                                    _ok_check)
        self.assertEqual(state, "rolled_back")
        self.assertIn("rolled_back", detail)
        self.assertEqual(self.target.read_bytes(), BASE, "运行文件保持先前的原字节")

    def test_untrusted_backup_source_reports_rollback_failed(self):
        # 2.3-F03：现场冲突且备份在保留期间被改写（恢复源不可信）→ rollback_failed，现场保留
        real_replace = deploy_hot._replace_retrying

        def replace_foreign_and_poison_backup(tmp, target):
            real_replace(tmp, target)
            target.write_bytes(FOREIGN)
            for backup in self.run.glob(".pre-*"):   # 备份期复核之后、回读之前被改写
                backup.write_bytes(b"poisoned-backup")

        with mock.patch.object(deploy_hot, "_replace_retrying", replace_foreign_and_poison_backup):
            state, detail = deploy_hot.install_file(self._step(), self.run, "issue-1", "20261126-120000",
                                                    _ok_check)
        self.assertEqual(state, "rollback_failed")
        self.assertIn("rollback_failed", detail)
        self.assertEqual(self.target.read_bytes(), FOREIGN, "第三方写入保留")

    def test_new_file_readback_mismatch_preserves_scene(self):
        # 新建文件无备份：回读不一致同样保留现场并报 rollback_conflict，绝不删他人/异常内容
        real_replace = deploy_hot._replace_retrying

        def replace_then_foreign(tmp, target):
            real_replace(tmp, target)
            target.write_bytes(FOREIGN)

        with mock.patch.object(deploy_hot, "_replace_retrying", replace_then_foreign):
            state, detail = deploy_hot.install_file(self._step(work=b"z = 3\n", run=None, name="zusage.py"),
                                                    self.run, "issue-1", "20261126-120000", _ok_check)
        self.assertEqual(state, "verify")
        self.assertIn("rollback_conflict", detail)
        self.assertEqual((self.run / "zusage.py").read_bytes(), FOREIGN, "现场内容保留")

    def test_a_new_file_that_appears_after_planning_is_not_overwritten(self):
        # 甄别时运行目录里没有这个热文件（run=None）；替换之前别处把它放了进来。这一支没有备份可复验，
        # 写前比对是唯一防线：不覆盖、不留临时文件
        def racing_check(path, name, node="node"):
            _write(self.run, "zusage.py", FOREIGN)   # 甄别之后、替换之前，别处新建了同一个文件
            return True, ""
        state, detail = deploy_hot.install_file(self._step(work=b"x = 1\n", run=None, name="zusage.py"),
                                                self.run, "issue-1", "20261126-120000", racing_check)
        self.assertEqual(state, "race")
        self.assertEqual((self.run / "zusage.py").read_bytes(), FOREIGN, "不覆盖别处刚放入的文件")
        self.assertFalse(any(name.startswith(".zusage.py.") for name in self._leftovers()))

    def test_new_file_is_created_without_a_backup(self):
        state, detail = deploy_hot.install_file(self._step(work=b"x = 1\n", run=None, name="zusage.py"),
                                                self.run, "issue-1", "20261126-120000", _ok_check)
        self.assertEqual(state, "ok")
        self.assertIn("新建", detail)
        self.assertEqual((self.run / "zusage.py").read_bytes(), b"x = 1\n")

    def test_cold_file_is_never_in_a_deploy_step(self):
        self.assertIn("inject-main.cjs", deploy_hot.COLD_FILES)
        self.assertNotIn("inject-main.cjs", deploy_hot.HOT_FILES)

    @unittest.skipUnless(shutil.which("node"), "需要 node")
    def test_real_syntax_check(self):
        good = _write(self.run, "ok.js", b"console.log(1)\n")
        bad = _write(self.run, "bad.js", b"console.log(\n")
        broken = _write(self.run, "broken.py", b"def (:\n")
        self.assertEqual(deploy_hot.syntax_check(good, "ok.js")[0], True)
        self.assertEqual(deploy_hot.syntax_check(bad, "ok.js")[0], False)
        self.assertEqual(deploy_hot.syntax_check(broken, "broken.py")[0], False)
        self.assertEqual(deploy_hot.syntax_check(broken, "notes.txt"), (True, ""), "未知扩展名不检查")

    def test_missing_node_is_a_failed_check_not_a_crash(self):
        state = deploy_hot.syntax_check(self.run / "overlay.js", "overlay.js", node=str(self.run / "no-such-node"))
        self.assertEqual(state[0], False)
        self.assertIn("node --check 没跑成", state[1])


# 假常驻进程的命令行尾巴：脚本方式（旧）与模块方式（2026-12-12 起主进程一律用它）两种启动写法
_SERVE_SCRIPT_MODE = ["zusage.py", "serve"]
_SERVE_MODULE_MODE = ["-B", "-m", "zusage", "serve"]
_NOT_THE_KERNEL = ["-m", "othermod", "serve"]
_PERF_INSTANCE = ["-B", "-m", "zusage", "serve", "--perf"]   # 性能浮层专属的常驻实例：同一条子命令、末尾多一个标记，不算「状态条常驻进程」


class DeployHotResidentPidsTests(unittest.TestCase):
    """按命令行认常驻进程：两种启动写法都得认（只认脚本方式时，模块方式的常驻进程换没换都看不到），
    名字相近的别的模块不能被当成它。"""

    @staticmethod
    def _spawn(tail):
        return subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)", *tail],
                                stdin=subprocess.DEVNULL, creationflags=deploy_hot._NO_WINDOW)

    def _check(self):
        found = [self._spawn(_SERVE_SCRIPT_MODE), self._spawn(_SERVE_MODULE_MODE)]
        others = [self._spawn(_NOT_THE_KERNEL), self._spawn(_PERF_INSTANCE)]
        try:
            pids = deploy_hot.resident_pids()
            self.assertIsNotNone(pids, "本平台能查看进程")
            for proc in found:
                self.assertIn(proc.pid, pids, "命令行尾巴 %s 的假常驻进程必须被找到" % proc.args[4:])
            self.assertNotIn(others[0].pid, pids, "别的模块的 serve 不算")
            self.assertNotIn(others[1].pid, pids, "性能浮层专属的常驻实例（serve --perf）不算：开关 HUD 不该让「常驻进程已更替」误报")
        finally:
            for proc in found + others:
                proc.kill()
                proc.wait(timeout=10)

    @unittest.skipUnless(os.name == "nt" and Path(deploy_hot._WINDOWS_POWERSHELL).is_file(), "需要 Windows PowerShell")
    def test_windows_finds_both_serve_command_lines(self):
        self._check()   # 没有 pgrep 的平台按命令行筛进程（CIM 查询）

    @unittest.skipUnless(os.name != "nt" and shutil.which("pgrep"), "需要 pgrep")
    def test_posix_finds_both_serve_command_lines(self):
        self._check()


class DeployHotHarness:
    """临时工作树 + 临时运行目录 + 替身注入的 main() 入口（不起取证进程、不碰真实运行目录）。"""
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.work, self.run = Path(self._tmp.name) / "work", Path(self._tmp.name) / "run"
        self.work.mkdir()
        self.run.mkdir()
        self.work_patch = mock.patch.object(deploy_hot, "ROOT", self.work)
        self.work_patch.start()
        self.addCleanup(self.work_patch.stop)
        self.addCleanup(_forget_deploy_lock, self.run)
        _patch_stub_verified(self)   # 夹具无分片：六产物验证由真分片夹具覆盖，这里只测部署机械语义

    def _main(self, argv, evidence=None, pids=None, check=_ok_check, baselines=None, run_dir=None,
              alive=None, read=None):
        out, err = io.StringIO(), io.StringIO()
        injected = {}
        if check is not None:
            injected["check"] = check   # check=None：用脚本自己的语法预检（核对 --node 是否接到了它上面）
        if alive is not None:
            injected["alive"] = alive   # 业务域证据里的进程是否还在（缺省真查进程表）
        patch = mock.patch.object(deploy_hot, "_read_gen_evidence", read) if read is not None else None
        with contextlib.ExitStack() as stack:
            stack.enter_context(contextlib.redirect_stdout(out))
            stack.enter_context(contextlib.redirect_stderr(err))
            if patch:
                stack.enter_context(patch)
            code = deploy_hot.main(
                list(argv), run_dir=run_dir or self.run,
                baseline_of=lambda name: (baselines or {}).get(name, []),
                evidence=evidence or (lambda node, port: (False, "调试端口 9229 不可达")),
                pids=pids or (lambda: None), **injected)
        return code, out.getvalue()


class DeployHotMainTests(DeployHotHarness, unittest.TestCase):   # 夹具在前：TestCase 自己的空 setUp 会盖住后面的
    def test_node_flag_reaches_the_syntax_check(self):
        # --node 必须接到默认的语法预检上。Windows 开发机没有 node 时落到默认值，每个 .js/.cjs 都以
        # 「node --check 没跑成」失败，只有 .py 部署得了（2026-11-28 实测的混合态）
        _write(self.work, "quota-client.cjs", NEW)
        _write(self.run, "quota-client.cjs", BASE)
        seen = []

        def fake_run(cmd, **kwargs):
            seen.append((list(cmd), kwargs.get("env", {}).get("ELECTRON_RUN_AS_NODE")))
            return types.SimpleNamespace(returncode=0, stdout="", stderr="")
        with mock.patch.object(deploy_hot.subprocess, "run", fake_run):
            code, out = self._main(["--reason", "issue-1", "--wait", "0", "--node", "D:/ZCode/ZCode.exe"],
                                   check=None, baselines={"quota-client.cjs": [BASE]})
        self.assertEqual(code, 0, out)
        self.assertEqual([cmd[:2] for cmd, _ in seen], [["D:/ZCode/ZCode.exe", "--check"]])
        self.assertEqual(seen[0][1], "1", "宿主的 Electron 充当 Node 时必须自带 ELECTRON_RUN_AS_NODE=1")
        self.assertEqual((self.run / "quota-client.cjs").read_bytes(), NEW)

    def test_node_flag_reaches_the_transform_verifier(self):
        # WDA-301（2026-12-17 每日巡检）：--node 同样必须接到 #953 新增的独立转换验证上——裁判在进程内被调用，
        # 不经语法预检那条路。PATH 上没有 node 的 Windows 开发机上不转交，六个拼接产物全部以「node 不可用」
        # 被判 BLOCKED，一个都部署不了。这里不跑真裁判：任意存在的文件路径即可钉住「原样转交」，
        # 并钉住验证器按器材指纹重新加载之后仍然接着（否则部署中途改了器材，--node 就丢了）。
        node_path = str(Path(sys.executable))
        self.addCleanup(deploy_hot.set_verifier_node, None)
        _write(self.work, "quota-client.cjs", NEW)
        _write(self.run, "quota-client.cjs", BASE)
        code, out = self._main(["--reason", "issue-1", "--wait", "0", "--node", node_path],
                               baselines={"quota-client.cjs": [BASE]})
        self.assertEqual(code, 0, out)
        self.assertEqual(deploy_hot._transform_verifier().node_executable(), node_path)
        deploy_hot._verifier_module_fp = None   # 指纹变了：下一次取验证器会重新加载模块
        self.assertEqual(deploy_hot._transform_verifier().node_executable(), node_path,
                         "重新加载的验证器模块必须再接一次 --node")
        deploy_hot.set_verifier_node(None)
        self.assertEqual(deploy_hot._transform_verifier().node_executable(), real_node(),
                         "恢复默认后与验证器自己的解析一致（PATH 上的 node，其次 ZUSAGE_TEST_NODE）")

    def test_failed_module_is_not_reported_as_deployed(self):
        _write(self.work, "quota-client.cjs", b"console.log(\n")
        _write(self.run, "quota-client.cjs", BASE)
        broken = lambda path, name, node="node": (False, "SyntaxError: boom")   # noqa: E731
        code, out = self._main(["--reason", "issue-1", "--wait", "0"], check=broken,
                               baselines={"quota-client.cjs": [BASE]})
        self.assertEqual(code, 1)
        self.assertIn("失败    quota-client.cjs", out)
        self.assertNotIn("主进程模块", out, "没部署成功的模块不能报「已部署」")
        self.assertEqual((self.run / "quota-client.cjs").read_bytes(), BASE)
        self.assertEqual([p.name for p in self.run.iterdir()], ["quota-client.cjs"], "失败的部署不留备份和临时文件")

    def test_readonly_file_counts_as_blocked(self):
        _write(self.work, "overlay.js", NEW)
        target = _write(self.run, "overlay.js", BASE)
        target.chmod(0o444)
        self.addCleanup(target.chmod, 0o644)   # 只读文件会让临时目录清不掉
        # root 对只读文件仍有写权限：把可写判定替身成「只有它不可写」，断言在 CI 容器里也照跑
        with mock.patch.object(deploy_hot.os, "access", lambda p, mode, t=target: str(p) != str(t)):
            code, out = self._main(["--reason", "issue-1", "--wait", "0"], baselines={"overlay.js": [BASE]})
        self.assertEqual(code, 1)
        self.assertIn("受阻    overlay.js", out)
        self.assertIn("失败 0，受阻 1", out)
        self.assertEqual(target.read_bytes(), BASE)

    def test_unexpected_oserror_on_one_file_is_reported_not_raised(self):
        # 单个文件上的意外异常不该中断整批；它可能发生在替换之后（回读、改 mtime），所以不声称「运行文件未动」
        _write(self.work, "quota-client.cjs", NEW)
        _write(self.run, "quota-client.cjs", BASE)
        with mock.patch.object(deploy_hot, "install_file", side_effect=OSError("disk full")):
            code, out = self._main(["--reason", "issue-1", "--wait", "0"], baselines={"quota-client.cjs": [BASE]})
        self.assertEqual(code, 1)
        self.assertIn("失败    quota-client.cjs：disk full", out)
        self.assertNotIn("运行文件未动", out)
        self.assertIn("收尾：有未完成项（失败 1，受阻 0）", out)

    def test_dry_run_prints_the_plan_and_writes_nothing(self):
        _write(self.work, "overlay.js", NEW)
        _write(self.run, "overlay.js", BASE)
        code, out = self._main(["--dry-run"], baselines={"overlay.js": [BASE]})
        self.assertEqual(code, 0)
        self.assertIn("待部署  overlay.js", out)
        self.assertEqual(sorted(p.name for p in self.run.iterdir()), ["overlay.js"])
        self.assertEqual((self.run / "overlay.js").read_bytes(), BASE)

    def test_real_deploy_requires_a_reason(self):
        with self.assertRaises(SystemExit) as raised:
            self._main([])
        self.assertEqual(raised.exception.code, 2)

    def test_reason_with_spaces_is_rejected(self):
        with self.assertRaises(SystemExit):
            self._main(["--reason", "issue 483"])

    def test_files_outside_the_hot_list_are_rejected(self):
        with self.assertRaises(SystemExit):
            self._main(["--dry-run", "--files", "config.json"])

    def test_missing_runtime_dir_exits_two(self):
        code, _ = self._main(["--dry-run"], run_dir=self.run / "nope")
        self.assertEqual(code, 2)

    def test_deploy_with_generation_advance_is_verified(self):
        _write(self.work, "overlay.js", NEW)
        _write(self.run, "overlay.js", BASE)
        answers = [(True, [{"url": PAGE, "gen": 3, "version": "v1"}]), (True, [{"url": PAGE, "gen": 4, "version": "v2"}])]
        code, out = self._main(["--reason", "issue-1", "--wait", "0"], evidence=lambda n, p: answers.pop(0),
                               baselines={"overlay.js": [BASE]})
        self.assertEqual(code, 0)
        self.assertIn("已部署  overlay.js", out)
        self.assertIn("渲染端热重载：已验证", out)
        self.assertEqual((self.run / "overlay.js").read_bytes(), NEW)
        self.assertEqual(len(list(self.run.glob(".pre-issue-1-*-overlay.js"))), 1)

    def test_unreachable_debug_port_keeps_the_pending_wording(self):
        _write(self.work, "overlay.js", NEW)
        _write(self.run, "overlay.js", BASE)
        code, out = self._main(["--reason", "issue-1", "--wait", "0"], baselines={"overlay.js": [BASE]})
        self.assertEqual(code, 0)
        self.assertIn("无法取证", out)
        self.assertIn("已部署、待重注入验证", out)
        self.assertNotIn("已验证", out)

    def test_no_generation_advance_is_reported_as_pending(self):
        _write(self.work, "overlay.js", NEW)
        _write(self.run, "overlay.js", BASE)
        same = lambda n, p: (True, [{"url": PAGE, "gen": 7, "version": "v1"}])   # noqa: E731
        code, out = self._main(["--reason", "issue-1", "--wait", "0"], evidence=same, baselines={"overlay.js": [BASE]})
        self.assertEqual(code, 0, "部署本身成功，取证未得不算部署失败")
        self.assertIn("没有取到代际递增的证据", out)
        self.assertIn("已部署、待重注入验证", out)

    def test_protected_file_is_left_alone_and_fails_the_run(self):
        _write(self.work, "overlay.js", NEW)
        _write(self.run, "overlay.js", BASE)
        _write(self.work, "zusage.py", b"x = 1\n")
        _write(self.run, "zusage.py", FOREIGN)
        code, out = self._main(["--reason", "issue-1", "--wait", "0"], baselines={"overlay.js": [BASE]})
        self.assertEqual(code, 1)
        self.assertIn("受保护  zusage.py", out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), FOREIGN)
        self.assertEqual((self.run / "overlay.js").read_bytes(), NEW, "不受阻的文件照常部署")

    def test_daemon_replacement_is_detected(self):
        _write(self.work, "zusage.py", NEW)
        _write(self.run, "zusage.py", BASE)
        pids = [{111}, {222}]
        code, out = self._main(["--reason", "issue-1", "--wait", "0"], pids=lambda: pids.pop(0),
                               baselines={"zusage.py": [BASE]})
        self.assertEqual(code, 0)
        self.assertIn("常驻 zusage 进程：已更替", out)

    def test_main_process_modules_are_reported_as_behaviour_check(self):
        _write(self.work, "quota-client.cjs", NEW)
        _write(self.run, "quota-client.cjs", BASE)
        code, out = self._main(["--reason", "issue-1", "--wait", "0"], baselines={"quota-client.cjs": [BASE]})
        self.assertEqual(code, 0)
        self.assertIn("主进程模块 quota-client.cjs：已部署", out)


class DeployHotResidentPidsOutputTests(unittest.TestCase):
    """Windows 分支的输出解析：真查询放在下面的真机用例里，这里用替身覆盖异常形态。"""

    def _pids(self, run_result):
        answer = types.SimpleNamespace(returncode=0, stdout="1234\nProgress 5\n", stderr="")

        def fake_run(*_args, **_kwargs):
            if isinstance(run_result, BaseException):
                raise run_result
            return run_result or answer
        with mock.patch.object(deploy_hot.os, "name", "nt"), \
                mock.patch.object(deploy_hot, "_WINDOWS_POWERSHELL", __file__), \
                mock.patch.object(deploy_hot.subprocess, "run", fake_run):
            return deploy_hot.resident_pids()

    def test_only_numeric_tokens_become_pids(self):
        # PowerShell 夹带的进度行之类不能让取证抛异常（此前 int() 直接 ValueError 穿出 main）
        self.assertEqual(self._pids(None), {1234})

    def test_a_failed_query_is_unknown_not_empty(self):
        # 空集会被 main 当成「常驻进程已更替」：查询失败必须返回 None（无法判定）
        failed = types.SimpleNamespace(returncode=1, stdout="", stderr="boom")
        self.assertIsNone(self._pids(failed))
        self.assertIsNone(self._pids(OSError("PowerShell did not start")))


class DeployHotCliTests(unittest.TestCase):
    def test_cli_survives_a_non_utf8_pipe(self):
        # Windows 非 CJK 代码页的管道上，中文报错会让脚本以 traceback 收场：接管道时编不了的字符转义
        env = {key: os.environ[key] for key in ("PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP") if key in os.environ}
        env.update(PYTHONIOENCODING="cp1252", PYTHONDONTWRITEBYTECODE="1")
        proc = subprocess.run([sys.executable, "-B", str(ROOT / "scripts" / "deploy_hot.py"), "--dry-run",
                               "--runtime", str(ROOT / "no-such-runtime-dir")], cwd=str(ROOT), env=env,
                              stdin=subprocess.DEVNULL, capture_output=True, timeout=60,
                              creationflags=deploy_hot._NO_WINDOW)
        err = proc.stderr.decode("utf-8", "replace")
        self.assertEqual(proc.returncode, 2, err)
        self.assertNotIn("Traceback", err)


def _prune_stamp(seconds):
    """按 deploy_hot 的备份时间戳格式构造一个「现在 - seconds」的本地时间戳串。"""
    return time.strftime("%Y%m%d-%H%M%S", time.localtime(time.time() - seconds))


def _prune_old(hours_extra=0):
    return _prune_stamp(seconds=25 * 3600 + 3600 * hours_extra)


class DeployHotBackupNameTests(unittest.TestCase):
    """严格匹配 `.pre-<原因>-<时间戳>-<文件名>`：只认本工具部署文件全集内的名字。"""

    def test_strict_shapes(self):
        parse = deploy_hot.parse_backup_name
        self.assertEqual(parse(".pre-fix-20261118-085209-overlay.js"), ("overlay.js", "20261118-085209"))
        # 原因本身可含点、数字与短横（真机实样：.pre-audit-20261201-20261201-044832-overlay.js）
        self.assertEqual(parse(".pre-audit-20261201-20261201-044832-overlay.js"),
                         ("overlay.js", "20261201-044832"))
        # 冷文件也在本工具的文件全集里（同名模板的手工备份可被认领）
        self.assertEqual(parse(".pre-merge-ba2561e-20261116-031719-inject-main.cjs"),
                         ("inject-main.cjs", "20261116-031719"))
        self.assertEqual(parse(".pre-host319-20261120-235710-fastfetch-manager.cjs"),
                         ("fastfetch-manager.cjs", "20261120-235710"))

    def test_rejects_non_tool_shapes(self):
        parse = deploy_hot.parse_backup_name
        # 时间戳不是 %Y%m%d-%H%M%S（真机实样：.pre-glr-162358-model-puller.cjs 只有 HHMMSS）
        self.assertIsNone(parse(".pre-glr-162358-model-puller.cjs"))
        # 日历上不存在的日期
        self.assertIsNone(parse(".pre-x-20261301-000000-overlay.js"))
        # 名字不在部署全集（真机实样：别的会话手工部署 renderer_bridge.py / runtime_lock.py 的备份）
        self.assertIsNone(parse(".pre-ack-hardening-023754-runtime_lock.py"))
        self.assertIsNone(parse(".pre-lockwin-180220-renderer_bridge.py"))
        self.assertIsNone(parse(".pre-v416sync-124428-renderer_bridge.py"))
        # 没有文件名段
        self.assertIsNone(parse(".pre-issue255-syntax-check-20261107-144438"))
        self.assertIsNone(parse(".pre-v319-ws4px-20261110-031854"))
        # 裸前缀 / 空原因 / 原因超长 / 别的工具的前缀
        self.assertIsNone(parse(".pre-x"))
        self.assertIsNone(parse(".pre--20261118-085209-overlay.js"))
        self.assertIsNone(parse(".pre-" + "a" * 41 + "-20261118-085209-overlay.js"))
        self.assertIsNone(parse(".pre-acthreshold-2026-11-18T08-52-09-zcode.cjs"))
        self.assertIsNone(parse("overlay.js"))


class DeployHotBackupPruneTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)
        self.run = self.tmp / "run"
        self.work = self.tmp / "work"
        self.run.mkdir()
        self.work.mkdir()
        self.addCleanup(_forget_deploy_lock, self.run)

    def _mk(self, name):
        (self.run / name).write_bytes(b"backup\n")
        return self.run / name

    def _mk_backlog(self, target, stamps):
        return [self._mk(f".pre-dev-{stamp}-{target}") for stamp in stamps]

    def _plan(self, **kwargs):
        return deploy_hot.plan_backup_prune(self.run, **kwargs)

    def _main(self, argv, baselines=None):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = deploy_hot.main(list(argv), run_dir=self.run,
                                   baseline_of=lambda name: (baselines or {}).get(name, []),
                                   check=_ok_check, evidence=lambda node, port: (False, "x"),
                                   pids=lambda: None)
        return code, out.getvalue()

    def test_keep_ten_newest_per_target_and_touch_nothing_else(self):
        # 15 个超 24 小时的备份（升序 = 最旧在前）：只删最旧的 5 个，最新 10 个保留
        stamps = [_prune_stamp(seconds=3600 * (24 * 40 - i)) for i in range(15)]
        backlog = self._mk_backlog("overlay.js", stamps)
        # 名字不在全集 / 时间戳解析不了 / 无文件名段 / 目录 / 子目录嵌套 / 临时文件：一律不碰
        foreign = [self._mk(".pre-glr-162358-model-puller.cjs"),
                   self._mk(".pre-ack-hardening-023754-runtime_lock.py"),
                   self._mk(".pre-issue255-syntax-check-20261107-144438"),
                   self._mk(".tmp-leftover")]
        (self.run / ".pre-fix-20251201-000000-zusage.py").mkdir()
        nested = self.run / "sub"
        nested.mkdir()
        (nested / f".pre-dev-{_prune_old()}-overlay.js").write_bytes(b"nested\n")
        doomed, kept = self._plan()
        self.assertEqual(sorted(p.name for p in doomed), sorted(p.name for p in backlog[:5]),
                         "只删每个目标最旧的、超出保留数的备份")
        self.assertEqual(kept, 10)
        deleted, failed, kept_n = deploy_hot.run_backup_prune(self.run, log=lambda *_: None)
        self.assertEqual(deleted, 5)
        self.assertEqual(failed, [])
        for path in backlog[5:] + foreign:
            self.assertTrue(path.exists(), f"{path.name} 不该被删")
        self.assertTrue((self.run / ".pre-fix-20251201-000000-zusage.py").exists(), "目录不该被碰")
        self.assertTrue((nested / f".pre-dev-{_prune_old()}-overlay.js").exists(), "只扫运行目录顶层，子目录不碰")

    def test_younger_than_24h_is_never_deleted(self):
        # 12 个一小时内的新备份：哪怕超过保留数也全留（24 小时地板）
        self._mk_backlog("overlay.js", [_prune_stamp(seconds=60 * (i + 1)) for i in range(12)])
        doomed, kept = self._plan()
        self.assertEqual(doomed, [])
        self.assertEqual(kept, 12)

    def test_floor_and_keep_compose(self):
        # 12 个备份：最新 5 个在一小时内，其余超 24 小时——只删下标 0、1 的两个最旧超龄备份
        old = sorted(_prune_old(hours_extra=i) for i in range(7))   # 升序 = 最旧在前
        young = sorted(_prune_stamp(seconds=60 * (i + 1)) for i in range(5))
        backlog = self._mk_backlog("zusage.py", old + young)
        doomed, kept = self._plan()
        self.assertEqual(sorted(p.name for p in doomed),
                         sorted(p.name for p in backlog[:2]),
                         "只删最旧的两个超 24 小时备份")
        self.assertEqual(kept, 10)

    def test_current_run_backups_are_protected_even_with_an_old_stamp(self):
        # 11 个陈旧备份里最旧的一个若是本次运行刚创建的（时钟倒流时备份可带旧时间戳），也不删
        backlog = self._mk_backlog("overlay.js", [f"202512{i:02d}-000000" for i in range(1, 12)])
        fresh = self._mk(f".pre-dev-20251130-000000-overlay.js")
        doomed, _kept = self._plan(protected={fresh.name})
        self.assertNotIn(fresh, doomed, "本次运行刚创建的备份永不删")
        self.assertEqual([p.name for p in doomed], [backlog[0].name])
        doomed_all, _kept = self._plan()
        self.assertIn(fresh, doomed_all, "没有保护名单时它本该入选（对照，证明保护名单真的起作用）")

    def test_plan_is_read_only(self):
        backlog = self._mk_backlog("overlay.js", [f"202512{i:02d}-000000" for i in range(1, 13)])
        doomed, _kept = self._plan()
        self.assertEqual(len(doomed), 2)
        for path in backlog:
            self.assertTrue(path.exists(), "计划阶段不删任何文件")

    def test_standalone_mode_deletes_without_a_reason(self):
        self._mk_backlog("overlay.js", [f"202512{i:02d}-000000" for i in range(1, 13)])
        code, out = self._main(["--prune-backups"])
        self.assertEqual(code, 0, out)
        remaining = [p.name for p in self.run.iterdir()]
        self.assertEqual(len(remaining), 10)
        self.assertIn("备份清理", out)

    def test_dry_run_flag_also_applies_to_prune(self):
        backlog = self._mk_backlog("overlay.js", [f"202512{i:02d}-000000" for i in range(1, 13)])
        code, out = self._main(["--prune-backups", "--dry-run"])
        self.assertEqual(code, 0, out)
        for path in backlog:
            self.assertTrue(path.exists(), "--dry-run 下清理只打印计划")
        self.assertIn("将删", out)

    def test_prune_failure_is_reported_and_fails_standalone_mode(self):
        backlog = self._mk_backlog("overlay.js", [f"202512{i:02d}-000000" for i in range(1, 13)])
        real_unlink = deploy_hot.os.unlink

        def failing_unlink(path, *args, **kwargs):
            if str(path) == str(backlog[0]):
                raise PermissionError(32, "另一个进程正在使用此文件")
            return real_unlink(path, *args, **kwargs)

        with mock.patch.object(deploy_hot.os, "unlink", failing_unlink):
            code, out = self._main(["--prune-backups"])
        self.assertEqual(code, 1, "单独清理模式有删失败必须非零退出")
        self.assertIn(backlog[0].name, out, "删失败的文件要点名")
        self.assertIn("删失败", out)

    def test_deploy_mode_exit_code_survives_a_failed_prune(self):
        _write(self.work, "zusage.py", NEW)
        _write(self.run, "zusage.py", BASE)
        self._mk_backlog("zusage.py", [f"202512{i:02d}-000000" for i in range(1, 13)])
        real_unlink = deploy_hot.os.unlink

        def failing_unlink(path, *args, **kwargs):
            if str(path).endswith("-zusage.py"):
                raise PermissionError(32, "另一个进程正在使用此文件")
            return real_unlink(path, *args, **kwargs)

        with mock.patch.object(deploy_hot.os, "unlink", failing_unlink), \
                mock.patch.object(deploy_hot, "ROOT", self.work):
            code, out = self._main(["--reason", "issue-1", "--wait", "0", "--prune-backups"],
                                   baselines={"zusage.py": [BASE]})
        self.assertEqual(code, 0, out)
        self.assertIn("备份清理未完成", out, "摘要要能看出清理未完成")
        self.assertIn("已部署", out)

    def test_deploy_then_prune_keeps_the_backup_created_by_this_run(self):
        _write(self.work, "zusage.py", NEW)
        _write(self.run, "zusage.py", BASE)
        backlog = self._mk_backlog("zusage.py", [f"202512{i:02d}-000000" for i in range(1, 13)])
        with mock.patch.object(deploy_hot, "ROOT", self.work):
            code, out = self._main(["--reason", "issue-1", "--wait", "0", "--prune-backups"],
                                   baselines={"zusage.py": [BASE]})
        self.assertEqual(code, 0, out)
        created = [p for p in self.run.iterdir() if p.name.startswith(".pre-issue-1-")]
        self.assertEqual(len(created), 1, "部署留下一份新备份")
        self.assertTrue(created[0].exists(), "本次运行刚创建的备份不被清理")
        # 12 个旧备份 + 本次新备份共 13 个：保留最新 10 个 = 新备份 + 最新的 9 个旧备份，删最旧 3 个
        for path in backlog[3:]:
            self.assertTrue(path.exists(), f"{path.name} 保留")
        for path in backlog[:3]:
            self.assertFalse(path.exists(), f"{path.name} 应已删除")
        self.assertTrue((self.run / "zusage.py").exists())


class DeployHotReparsePointSkipTests(unittest.TestCase):
    """符号链接 / 重解析点跳过不跟随（重解析点只在 Windows 上可构造）。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.run = Path(self._tmp.name)

    @unittest.skipUnless(os.name == "nt", "junction（重解析点）只在 Windows 上可构造")
    def test_windows_junction_named_like_a_backup_is_skipped(self):
        import _winapi   # Windows 专属，junction 只在 win32 上创建
        elsewhere = self.run / "elsewhere"
        elsewhere.mkdir()
        (elsewhere / "payload.txt").write_bytes(b"x")
        junction = self.run / ".pre-dev-20251201-000000-overlay.js"
        _winapi.CreateJunction(str(elsewhere), str(junction))
        doomed, _kept = deploy_hot.plan_backup_prune(self.run)
        self.assertEqual(doomed, [], "重解析点一律跳过，不跟随也不删")
        self.assertTrue(junction.exists())

    @unittest.skipUnless(os.name == "posix", "POSIX 才默认允许创建文件符号链接")
    def test_posix_symlink_named_like_a_backup_is_skipped(self):
        target = self.run / "real.bin"
        target.write_bytes(b"x")
        link = self.run / ".pre-dev-20251201-000000-overlay.js"
        os.symlink(target.name, link)
        doomed, _kept = deploy_hot.plan_backup_prune(self.run)
        self.assertEqual(doomed, [], "符号链接跳过不跟随")


class DeployHotUniverseTests(DeployHotMainTests):
    """v661 机械化防线：台账驱动的部署全集（分类完整性）、未登记告警、依赖闭包自检。"""

    def test_ledger_code_files_all_classified(self):
        """sync_plugin 台账里每个顶层代码文件必须恰好落入一个部署类别或 NONDEPLOY——
        新文件进了台账却没分类时，本用例红（逼出分类决定，杜绝「清单知道、部署不知道」）。"""
        ledger = set(deploy_hot._LEDGER_FILES) | set(deploy_hot._LEDGER_PLUGIN_ONLY)
        buckets = (set(deploy_hot.HOT_FILES) | set(deploy_hot.COLD_FILES) | set(deploy_hot.DOMAIN_FILES)
                   | set(deploy_hot.SYNC_ONLY_FILES)
                   | set(deploy_hot.PLUGIN_COLD_FILES) | set(deploy_hot.PLUGIN_VIEW_FILES) | set(deploy_hot.NONDEPLOY_FILES))
        top_level_code = {n for n in ledger if "/" not in n and n.endswith((".cjs", ".js", ".py"))}
        self.assertTrue(top_level_code <= buckets, "未分类的台账文件: " + ", ".join(sorted(top_level_code - buckets)))
        # 关键成员落位抽查（⊆ 断言因 NONDEPLOY 为余集而对「有无分类」恒真，此处钉实质归类）
        self.assertIn("overlay.js", deploy_hot.HOT_FILES)
        self.assertIn("inject-main.cjs", deploy_hot.COLD_FILES)
        self.assertIn("main-supervisor.cjs", deploy_hot.COLD_FILES, "监督核是冷文件")
        self.assertIn("domain-git.cjs", deploy_hot.DOMAIN_FILES, "业务域可热部署，不再落可信同步")
        self.assertNotIn("domain-git.cjs", deploy_hot.SYNC_ONLY_FILES)
        self.assertIn("runtime_lock.py", deploy_hot.SYNC_ONLY_FILES)
        # 台账里的每个 domain-*.cjs 都在业务域类别里（新抽的域自动获得同样的部署通道）
        self.assertEqual({n for n in ledger if n.startswith("domain-")}, set(deploy_hot.DOMAIN_FILES))
        self.assertIn("README.md", deploy_hot.NONDEPLOY_FILES)
        self.assertIn(".zcode-plugin/plugin.json", deploy_hot.NONDEPLOY_FILES)
        # 类别互斥：一个文件只属于一个类别
        overlap = ((set(deploy_hot.HOT_FILES) & set(deploy_hot.COLD_FILES))
                   | (set(deploy_hot.HOT_FILES) & set(deploy_hot.SYNC_ONLY_FILES))
                   | (set(deploy_hot.COLD_FILES) & set(deploy_hot.SYNC_ONLY_FILES))
                   | (set(deploy_hot.HOT_FILES) & set(deploy_hot.PLUGIN_COLD_FILES))
                   | (set(deploy_hot.COLD_FILES) & set(deploy_hot.PLUGIN_COLD_FILES))
                   | (set(deploy_hot.PLUGIN_COLD_FILES) & set(deploy_hot.PLUGIN_VIEW_FILES))
                   | (set(deploy_hot.DOMAIN_FILES) & set(deploy_hot.HOT_FILES))
                   | (set(deploy_hot.DOMAIN_FILES) & set(deploy_hot.COLD_FILES))
                   | (set(deploy_hot.DOMAIN_FILES) & set(deploy_hot.SYNC_ONLY_FILES))
                   | (set(deploy_hot.DOMAIN_FILES) & set(deploy_hot.PLUGIN_COLD_FILES))
                   | (set(deploy_hot.DOMAIN_FILES) & set(deploy_hot.PLUGIN_VIEW_FILES)))
        self.assertEqual(overlap, set())
        # 台账里的行情三件与扩展宿主必须落在插件面类别（本事故的根治锚点）
        for name in ("extension-main.cjs", "extension-market.cjs", "market-engine.cjs"):
            self.assertIn(name, deploy_hot.PLUGIN_COLD_FILES)
        self.assertIn("extension-view-market.js", deploy_hot.PLUGIN_VIEW_FILES)
        # 插件面独有的代码文件必须显式表态：进部署面（PLUGIN_COLD / PLUGIN_VIEW），或进下面这份「有意只留在
        # 插件目录、不部署」的名单。NONDEPLOY 是余集——没表态的新文件会静默落进去，既不告警也不进任何部署计划，
        # 按路径拉起的 worker 型文件更没有闭包审计兜底；上面几条成员抽查只钉已知成员，拦不住下一个新文件
        # （每日巡检 W2-1：本用例的 docstring 承诺「没分类就红」，此前对未表态的新文件并不成立）
        intentional_nondeploy_code = {"overlay_install.py", "plugin_auto_update.py", "restart_notice.py"}
        plugin_only_code = {n for n in set(deploy_hot._LEDGER_PLUGIN_ONLY)
                            if "/" not in n and n.endswith((".cjs", ".js", ".py"))}
        unspoken = (plugin_only_code - set(deploy_hot.PLUGIN_COLD_FILES) - set(deploy_hot.PLUGIN_VIEW_FILES)
                    - intentional_nondeploy_code)
        self.assertEqual(unspoken, set(),
                         "插件面独有代码文件没有显式表态（部署面 / 有意不部署）: " + ", ".join(sorted(unspoken)))
        self.assertEqual(intentional_nondeploy_code - plugin_only_code, set(),
                         "「有意不部署」名单里有文件已不在台账，从名单删掉它")

    def test_community_files_are_classified_for_deploy(self):
        """T059（specs/community.md）：社区讨论的扩展侧文件与视图产物必须落插件面类别——
        扩展侧是插件冷文件（扩展宿主激活期加载，完全重启后生效），视图页是纯文本页面（不走 node --check）；
       两者都绝不能进热文件／业务域／可信同步，但必须能用 --files 点名。"""
        plugin_cold = ("extension-community.cjs", "community-preferences.cjs", "community-github.cjs",
                       "community-participation.cjs",
                       "community-upload.cjs",
                       "community-local.cjs",
                       "community-oauth.cjs",
                       "community-auth.cjs", "community-cache.cjs", "community-write.cjs")
        for name in plugin_cold:
            self.assertIn(name, deploy_hot.PLUGIN_COLD_FILES, name)
            self.assertIn(name, deploy_hot.DEPLOYABLE_FILES, name)
            self.assertNotIn(name, deploy_hot.HOT_FILES, name)
            self.assertNotIn(name, deploy_hot.DOMAIN_FILES, name)
            self.assertNotIn(name, deploy_hot.SYNC_ONLY_FILES, name)
        self.assertIn("extension-view-community.js", deploy_hot.PLUGIN_VIEW_FILES)
        self.assertIn("extension-view-community.js", deploy_hot.DEPLOYABLE_FILES)
        self.assertNotIn("extension-view-community.js", deploy_hot.PLUGIN_COLD_FILES, "视图页不按代码做语法检查")
        self.assertNotIn("extension-view-community.js", deploy_hot.HOT_FILES)
        # 视图产物由分片拼接：deploy_hot 的重建规格必须指向真实构建器与源目录
        self.assertEqual(deploy_hot._BUNDLE_SPECS.get("extension-view-community.js"),
                         ("scripts/build_community_view.py", "src/community-view", "root"))
        for name in plugin_cold + ("extension-view-community.js",):
            self.assertNotIn(name, deploy_hot.NONDEPLOY_FILES, "社区文件参与部署，不能落 NONDEPLOY 余集: " + name)

    def test_source_rel_maps_plugin_only_names(self):
        self.assertEqual(deploy_hot.source_rel("overlay.js"), "overlay.js")
        self.assertEqual(deploy_hot.source_rel("extension-market.cjs"),
                         deploy_hot.PLUGIN_PREFIX + "extension-market.cjs")

    def test_scan_unregistered_flags_stray_code_files_only(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        plugin_dir = Path(tmp.name)
        _write(plugin_dir, "extension-market.cjs", b"x\n")          # 台账内：不告警
        _write(plugin_dir, "stray-module.cjs", b"x\n")              # 台账外代码：告警
        _write(plugin_dir, "notes.md", b"x\n")                      # 非代码扩展名：不管
        (plugin_dir / "__pycache__").mkdir()
        _write(plugin_dir, "__pycache__/x.py", b"x\n")              # 目录：不管
        self.assertEqual(deploy_hot.scan_unregistered(plugin_dir), ["stray-module.cjs"])

    def test_audit_reports_missing_require_and_entry_targets(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        run = Path(tmp.name)
        _write(run, "a.cjs", b'const m = require("./b.cjs"); const v = { entry: "./missing-view.js" };\n')
        _write(run, "b.cjs", b"module.exports = 1;\n")
        _write(run, "extension-view-market.js", b"<html>view</html>\n")   # 视图页不作为扫描源
        gaps = deploy_hot.audit_runtime_closure(run)
        self.assertEqual([(w, r) for w, r, _ in gaps], [("a.cjs", "./missing-view.js")])

    def test_audit_py_unguarded_import_missing_but_guarded_optional_ok(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        run = Path(tmp.name)
        _write(run, "hard.py", b"import overlay_install\nimport os\n")
        _write(run, "soft.py", b"try:\n    from overlay_install import resolve_paths\nexcept Exception:\n    pass\n")
        _write(run, "runtime_lock.py", b"X = 1\n")
        gaps = deploy_hot.audit_runtime_closure(run)
        self.assertEqual([(w, r) for w, r, _ in gaps], [("hard.py", "overlay_install.py")],
                         "未守卫的台账本地模块缺失要报；try/except 守卫的可选导入不报")

    def test_audit_reads_only_code_files_and_never_the_lock_file(self):
        """闭包自检只看代码（.cjs/.js/.py）：运行目录里的锁文件、配置等非代码文件一个字节都不读——
        WDA-245：业务域部署在 plugin-runtime.lock 锁内做闭包预演，Windows 上 msvcrt 锁是强制锁，
        读自己正持着的锁文件就是 PermissionError，整批部署带栈中止。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        run = Path(tmp.name)
        _write(run, "hub.cjs", b'const m = require("./mount.cjs");\n')
        _write(run, "mount.cjs", b"module.exports = 1;\n")
        _write(run, "zusage.py", b'import os\nimport token_rate\n')
        _write(run, "plugin-runtime.lock", b"\0")
        _write(run, "config.json", b"{}\n")
        _write(run, "turn-stats.js", b"var TS = 1;\n")
        read, real = [], deploy_hot.read_bytes

        def spy(path):
            read.append(Path(path).name)
            return real(path)

        with mock.patch.object(deploy_hot, "read_bytes", spy):
            gaps = deploy_hot.audit_runtime_closure(run)
        self.assertEqual([(w, r) for w, r, _ in gaps], [("zusage.py", "token_rate.py")], "缺的本地模块照报")
        self.assertEqual(sorted(read), ["hub.cjs", "mount.cjs", "turn-stats.js", "zusage.py"],
                         "非代码文件不读；沙箱视图页以外的 .js 照读")

    def test_audit_inside_the_held_sync_lock_does_not_raise(self):
        """本进程持着 plugin-runtime.lock 时做闭包自检不得抛错（Windows 上是决定性断言：BASE 在这里
        PermissionError；POSIX 的 flock 是建议锁，读得动，由上一条用例钉住「不读锁文件」）。"""
        _write(self.run, "inject-main.cjs", b'require("./domain-git.cjs");\n')
        _write(self.run, "domain-git.cjs", b"module.exports = 1;\n")
        with deploy_hot.file_lock(self.run / "plugin-runtime.lock"):
            self.assertEqual(deploy_hot.audit_runtime_closure(self.run), [])
        self.assertTrue((self.run / "plugin-runtime.lock").is_file(), "锁文件按设计不删")

    def test_main_audit_mode_exit_codes(self):
        _write(self.run, "a.cjs", b'require("./nope.cjs");\n')
        code, out = self._main(["--audit"])
        self.assertEqual(code, 1, out)
        self.assertIn("nope.cjs", out)
        _write(self.run, "nope.cjs", b"module.exports = 1;\n")
        code, out = self._main(["--audit"])
        self.assertEqual(code, 0, out)
        self.assertIn("闭包自检：通过", out)

    def test_main_blocks_unregistered_plugin_file(self):
        stray = self.work / "plugins" / deploy_hot.PLUGIN_NAME
        stray.mkdir(parents=True, exist_ok=True)
        _write(stray, "stray-hot.cjs", b"x\n")
        _write(stray, "extension-view-market.js", b"v\n")   # 台账内文件不触发告警
        _write(self.run, "overlay.js", BASE)
        _write(self.work, "overlay.js", NEW)
        code, out = self._main(["--reason", "issue-1", "--wait", "0", "--files", "overlay.js"],
                               baselines={"overlay.js": [BASE]})
        self.assertEqual(code, 1, out)
        self.assertIn("未登记", out)
        self.assertIn("stray-hot.cjs", out)
        self.assertEqual((self.run / "overlay.js").read_bytes(), NEW,
                         "未登记同 protected 语义：拦退出码，不拦其它文件的部署")

    def test_plugin_view_file_deploys_without_syntax_check(self):
        """沙箱视图页（node --check 不适用的纯文本页面）可部署且不走过失语法预检。"""
        view_dir = self.work / "plugins" / deploy_hot.PLUGIN_NAME
        view_dir.mkdir(parents=True, exist_ok=True)
        _write(view_dir, "extension-view-market.js", b"view body\n")
        calls = []

        def broken_check(path, name, node="node"):
            calls.append(name)
            return False, "boom"

        code, out = self._main(["--reason", "mkt", "--wait", "0", "--files", "extension-view-market.js"],
                               check=broken_check, baselines={})
        self.assertEqual(code, 0, out)
        self.assertEqual(calls, [], "视图页不做语法预检")
        self.assertEqual((self.run / "extension-view-market.js").read_bytes(), b"view body\n")

    def test_sync_only_files_report_but_do_not_deploy(self):
        name = deploy_hot.SYNC_ONLY_FILES[0]
        _write(self.work, name, NEW)
        _write(self.run, name, BASE)
        code, out = self._main(["--reason", "issue-1", "--wait", "0", "--files", name],
                               baselines={name: [BASE]})
        self.assertEqual(code, 1, out)
        self.assertIn("可信同步", out)
        self.assertEqual((self.run / name).read_bytes(), BASE, "可信同步类文件不写")

    def test_audit_skips_dot_prefixed_backups(self):
        """审查 M1：.pre-* 备份是留证不是部署面——旧备份引用已删模块不得把目录染红。"""
        _write(self.run, "quota-client.cjs", b'require("./model-puller.cjs");\n')
        _write(self.run, "model-puller.cjs", b"module.exports = 1;\n")
        _write(self.run, ".pre-issue-1-20261101-120000-model-puller.cjs", b'require("./market-client.cjs");\n')
        self.assertEqual(deploy_hot.audit_runtime_closure(self.run), [])

    def test_dry_run_closure_preview_uses_planned_bytes(self):
        """审查 M2：dry-run 把「计划部署后的字节」代入审计——运行目录旧 hub 不含新 require、
        依赖件缺席时，盘上字节查不出来（假绿灯），预演字节才现形；且不写入任何文件。"""
        plugin_dir = self.work / "plugins" / deploy_hot.PLUGIN_NAME
        plugin_dir.mkdir(parents=True, exist_ok=True)
        _write(plugin_dir, "extension-main.cjs", b'const m = require("./extension-market.cjs");\n')
        _write(self.run, "extension-main.cjs", b"console.log('old hub');\n")   # 旧字节无该 require
        rel = deploy_hot.source_rel("extension-main.cjs")
        code, out = self._main(["--dry-run", "--files", "extension-main.cjs"],
                               baselines={rel: [b"console.log('old hub');\n"]})
        self.assertEqual(code, 1, out)
        self.assertIn("extension-market.cjs", out)
        self.assertEqual((self.run / "extension-main.cjs").read_bytes(), b"console.log('old hub');\n", "dry-run 不写盘")
        _write(self.run, "extension-market.cjs", b"module.exports = 1;\n")   # 对照：依赖补齐后转绿
        code, out = self._main(["--dry-run", "--files", "extension-main.cjs"],
                               baselines={rel: [b"console.log('old hub');\n"]})
        self.assertEqual(code, 0, out)

    def test_dry_run_hub_with_missing_dep_together_passes(self):
        """审查二轮 MAJOR-1：hub＋挂载件同批部署、依赖件缺席于盘——overrides 豁免按裸名命中，预演放行。"""
        plugin_dir = self.work / "plugins" / deploy_hot.PLUGIN_NAME
        plugin_dir.mkdir(parents=True, exist_ok=True)
        _write(plugin_dir, "extension-main.cjs", b'const m = require("./extension-market.cjs");\n')
        _write(plugin_dir, "extension-market.cjs", b"module.exports = 1;\n")
        _write(self.run, "extension-main.cjs", b"console.log('old hub');\n")   # 依赖件不在运行目录
        rel = deploy_hot.source_rel("extension-main.cjs")
        code, out = self._main(["--dry-run", "--files", "extension-main.cjs", "extension-market.cjs"],
                               baselines={rel: [b"console.log('old hub');\n"]})
        self.assertEqual(code, 0, out)

    def test_required_py_imports_guard_scope(self):
        """审查 m-2：守卫只算 try 的 body；handler／orelse／finally 体均未守卫。
        except*（3.11+ TryStar）由实现分支守卫，低版本 ast 无法表达、不在本夹具。"""
        src = (
            "import os\n"
            "try:\n"
            "    import aa_guarded\n"
            "except ImportError:\n"
            "    import dd_handler\n"   # handler 体不守卫：异常路径里的 ImportError 照样外传
            "    pass\n"
            "else:\n"
            "    import bb_else\n"
            "finally:\n"
            "    import cc_fin\n"
        )
        names = deploy_hot.required_py_imports(src)
        self.assertIn("os", names)
        self.assertNotIn("aa_guarded", names)
        self.assertIn("dd_handler", names)
        self.assertIn("bb_else", names)
        self.assertIn("cc_fin", names)

    def test_new_file_deploy_gets_world_readable_mode(self):
        """审查 m-5：新建文件走 mkstemp（0600），落盘应对齐分发副本的 0644（按当前 umask 修）。
        Windows 没有 POSIX 权限位：mode 只跟随只读属性，0600 与 0644 落盘同为「可写」——那里能钉的是
        部署件不带只读属性（os.chmod(0o644) 的全部效果），精确位只在 POSIX 上断言。"""
        view_dir = self.work / "plugins" / deploy_hot.PLUGIN_NAME
        view_dir.mkdir(parents=True, exist_ok=True)
        _write(view_dir, "extension-view-market.js", b"view body\n")
        code, out = self._main(["--reason", "mkt", "--wait", "0", "--files", "extension-view-market.js"],
                               baselines={})
        self.assertEqual(code, 0, out)
        target = self.run / "extension-view-market.js"
        if os.name == "nt":
            st = target.stat()
            self.assertTrue(st.st_mode & stat.S_IWRITE, "Windows：部署件须可写")
            self.assertFalse(st.st_file_attributes & stat.FILE_ATTRIBUTE_READONLY, "Windows：部署件不带只读属性")
            return
        probe = os.umask(0o022)
        os.umask(probe)
        self.assertEqual(target.stat().st_mode & 0o777, 0o644 & ~probe)

    def test_audit_flag_conflicts_are_rejected(self):
        with self.assertRaises(SystemExit):
            self._main(["--audit", "--reason", "x"])
        with self.assertRaises(SystemExit):
            self._main(["--audit", "--files", "overlay.js"])
        with self.assertRaises(SystemExit):
            self._main(["--audit", "--prune-backups"])
        with self.assertRaises(SystemExit):
            self._main(["--audit", "--dry-run"])   # 四轮 MINOR-2：互斥臂随实现同步补全


# 运行目录引导层登记的业务域：git 单文件组；duo 双文件组（两份真实台账文件，用来验整组规则）
BOOTSTRAP = (
    "const LOADER_TRACKED = [\"inject-main.cjs\"];\n"
    "const MAIN_DOMAINS = [\n"
    "  { id: \"git\", files: [\"domain-git.cjs\"], services: [\"LOG\"], deps: { execFile } },\n"
    "  { id: \"duo\", files: [\"domain-turn-text.cjs\", \"domain-release-notes.cjs\"], deps: { HERE } },\n"
    "];\n"
)
DUO_A, DUO_B = "domain-turn-text.cjs", "domain-release-notes.cjs"
IDLE = {"timeouts": 0, "intervals": 0, "watchers": 0, "children": 0, "listeners": 0, "abortControllers": 0, "disposers": 0, "operations": 0}


def _group_row(name, digest, generation=1, transaction_id="boot-4242-x"):
    return {"state": "ACTIVE", "generation": generation, "transactionId": transaction_id, "source": "boot",
            "digest": digest, "files": [{"name": name, "sha256": digest, "size": len(digest)}],
            "resources": dict(IDLE), "pending": None, "lastOutcome": None, "epoch": 0}


def _group_row_files(names, generation=1, transaction_id="boot-4242-x"):
    """多文件组的证据行：files 按登记顺序列出全组。"""
    files = [{"name": name, "sha256": "boot-" + name, "size": 0} for name in names]
    return {"state": "ACTIVE", "generation": generation, "transactionId": transaction_id, "source": "boot",
            "digest": "boot-digest", "files": files, "resources": dict(IDLE), "pending": None, "lastOutcome": None, "epoch": 0}


def _evidence(groups, pid=4242, instance="inst-1"):
    """监督核落盘证据的最小形状（main-supervisor.cjs evidence()）。"""
    return {"schema": 1, "abi": 1, "runtimeInstanceId": instance, "identity": {"pid": pid, "startedAt": 7},
            "state": "ACTIVE", "reload": {"allowed": True}, "groups": groups}


class DeployHotDomainPlanTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.work, self.run = Path(self._tmp.name) / "work", Path(self._tmp.name) / "run"
        self.work.mkdir()
        self.run.mkdir()
        self.registry = {"git": ["domain-git.cjs"], "duo": [DUO_A, DUO_B]}

    def _plan(self, names, registry="default"):
        steps = deploy_hot.make_plan(names, self.work, self.run, lambda name: [BASE],
                                     self.registry if registry == "default" else registry)
        return {step["name"]: step for step in steps}

    def test_a_domain_file_is_deployable_and_knows_its_group(self):
        _write(self.work, "domain-git.cjs", NEW)
        _write(self.run, "domain-git.cjs", BASE)
        step = self._plan(["domain-git.cjs"])["domain-git.cjs"]
        self.assertEqual((step["action"], step["group"], step.get("auto", False)), ("deploy", "git", False))
        self.assertEqual(sorted(p.name for p in self.run.iterdir()), ["domain-git.cjs"], "规划不写盘")

    def test_a_sibling_that_differs_is_pulled_into_the_closure(self):
        _write(self.work, DUO_A, NEW)
        _write(self.run, DUO_A, BASE)
        _write(self.work, DUO_B, b"console.log('b new');\n")
        _write(self.run, DUO_B, BASE)
        steps = self._plan([DUO_A])
        self.assertEqual(steps[DUO_A]["action"], "deploy")
        self.assertEqual((steps[DUO_B]["action"], steps[DUO_B]["auto"], steps[DUO_B]["group"]), ("deploy", True, "duo"))
        self.assertNotIn("closure", steps[DUO_A])
        self.assertIn("（同组补齐）", deploy_hot.describe(steps[DUO_B]))

    def test_an_identical_sibling_is_listed_but_not_deployed(self):
        _write(self.work, DUO_A, NEW)
        _write(self.run, DUO_A, BASE)
        _write(self.work, DUO_B, BASE)
        _write(self.run, DUO_B, BASE)
        steps = self._plan([DUO_A])
        self.assertEqual(steps[DUO_B]["action"], "same")
        self.assertNotIn("closure", steps[DUO_A])

    def test_a_protected_missing_or_unregistered_sibling_blocks_the_whole_group(self):
        _write(self.work, DUO_A, NEW)
        _write(self.run, DUO_A, BASE)
        for label, work_bytes, run_bytes in (("受保护", b"console.log('new');\n", FOREIGN),
                                              ("缺失", None, BASE)):
            if work_bytes is not None:
                _write(self.work, DUO_B, work_bytes)
            else:
                (self.work / DUO_B).unlink(missing_ok=True)
            _write(self.run, DUO_B, run_bytes)
            steps = self._plan([DUO_A])
            self.assertEqual(steps[DUO_A]["action"], "deploy", label)
            self.assertEqual(steps[DUO_A]["closure"], [DUO_B], label)
            self.assertIn("闭包不全", deploy_hot.describe(steps[DUO_A]))
            self.assertIn(DUO_B, deploy_hot.describe(steps[DUO_A]))
        # 登记在引导层里、却不在分发台账的文件：同样让整组不部署
        _write(self.work, DUO_B, NEW)
        _write(self.run, DUO_B, BASE)
        steps = self._plan([DUO_A], registry={"duo": [DUO_A, "domain-not-in-ledger.cjs"]})
        self.assertEqual(steps["domain-not-in-ledger.cjs"]["action"], "not-in-ledger")
        self.assertIn("不在分发台账", deploy_hot.describe(steps["domain-not-in-ledger.cjs"]))
        self.assertEqual(steps[DUO_A]["closure"], ["domain-not-in-ledger.cjs"])

    def test_a_bootstrap_without_a_supervisor_leaves_domain_files_undeployed(self):
        _write(self.work, "domain-git.cjs", NEW)
        _write(self.run, "domain-git.cjs", BASE)
        step = self._plan(["domain-git.cjs"], registry=None)["domain-git.cjs"]
        self.assertEqual(step["action"], "unsupported")
        self.assertIn("没有主进程监督核", deploy_hot.describe(step))
        step = self._plan(["domain-git.cjs"], registry={"git": ["domain-git.cjs"]})  # 引导层没登记 duo 的文件
        other = deploy_hot.make_plan([DUO_A], self.work, self.run, lambda name: [], {"git": ["domain-git.cjs"]})[0]
        self.assertEqual(other["action"], "unregistered")
        self.assertIn("没有登记它所在的业务域", deploy_hot.describe(other))

    def test_cold_and_synced_files_cannot_ride_the_domain_channel(self):
        _write(self.work, "domain-git.cjs", NEW)
        _write(self.run, "domain-git.cjs", BASE)
        steps = deploy_hot.make_plan(["domain-git.cjs"], self.work, self.run, lambda name: [BASE],
                                     {"git": ["domain-git.cjs", "inject-main.cjs", "runtime_lock.py"]})
        by_name = {step["name"]: step for step in steps}
        self.assertEqual((by_name["inject-main.cjs"]["action"], by_name["runtime_lock.py"]["action"]), ("cold", "synced"))
        self.assertEqual(by_name["domain-git.cjs"]["closure"], ["inject-main.cjs", "runtime_lock.py"])


class DeployHotDomainTests(DeployHotHarness, unittest.TestCase):
    """业务域部署全流程：整组写入 → 发布就绪清单 → 等监督核证据；没有运行中的监督核时不发布清单。"""

    def setUp(self):
        super().setUp()
        _write(self.run, "inject-main.cjs", BOOTSTRAP.encode("utf-8"))

    def seed(self, *names):
        """工作树 NEW、运行目录 BASE；返回甄别用的基线表 {文件: [BASE]}（运行目录字节等于基线才可部署）。"""
        for name in names:
            _write(self.work, name, NEW)
            _write(self.run, name, BASE)
        return {name: [BASE] for name in names}

    def runtime_bytes(self, name):
        return (self.run / name).read_bytes()

    def evidence_before(self, groups=None):
        return _evidence(groups if groups is not None else {"git": _group_row("domain-git.cjs", "boot-digest")})

    def reader(self, before, outcome="ACTIVE", live_pid=4242, seen=None):
        """_read_gen_evidence 的替身：第一次给「部署前」证据，之后按盘上真实清单构造「部署后」证据。
        outcome=None 表示监督核一直没记到这次事务（等不到证据）。"""
        calls = []

        def read(run_dir):
            calls.append(1)
            if len(calls) == 1 or before is None:
                return before
            ready = Path(run_dir) / ".main-gen" / "ready"
            manifests = sorted(ready.glob("*.json")) if ready.is_dir() else []
            if not manifests or outcome is None:
                return before
            groups = dict(before["groups"])
            for path in manifests:
                manifest = json.loads(path.read_text(encoding="utf-8"))
                digest = deploy_hot.manifest_digest(manifest)
                files = [dict(item, size=0) for item in manifest["files"]]
                if outcome == "ACTIVE":
                    groups[manifest["group"]] = dict(_group_row("", digest, 2, manifest["transactionId"]), files=files)
                    groups[manifest["group"]]["lastOutcome"] = {"state": "ACTIVE", "transactionId": manifest["transactionId"],
                                                                "reason": "", "oldResources": dict(IDLE)}
                else:
                    groups[manifest["group"]] = _group_row("boot-digest", "boot-digest", 1, "boot-4242-x")
                    groups[manifest["group"]]["lastOutcome"] = {"state": outcome, "transactionId": manifest["transactionId"],
                                                                "reason": "健康检查未通过：probe", "oldResources": None}
            return _evidence(groups, pid=live_pid)
        if seen is not None:
            seen.append(calls)
        return read

    def ready_manifests(self):
        ready = self.run / ".main-gen" / "ready"
        return sorted(p.name for p in ready.iterdir()) if ready.is_dir() else []

    def test_domain_file_is_deployed_then_published_then_reported_hot_loaded_in_the_same_pid(self):
        baselines = self.seed("domain-git.cjs")
        seen = []
        report_path = Path(self._tmp.name) / "report.json"
        code, out = self._main(["--reason", "h4", "--wait", "5", "--files", "domain-git.cjs", "--report-json", str(report_path)],
                               baselines=baselines, read=self.reader(self.evidence_before(), seen=seen), alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        self.assertEqual(self.runtime_bytes("domain-git.cjs"), NEW)
        self.assertEqual(self.ready_manifests(), ["git.json"], "文件写完后才发布这一组的清单")
        manifest = json.loads((self.run / ".main-gen" / "ready" / "git.json").read_text(encoding="utf-8"))
        self.assertEqual([(item["name"], item["sha256"]) for item in manifest["files"]],
                         [("domain-git.cjs", hashlib.sha256(NEW).hexdigest())], "清单列的是运行目录现有字节的摘要")
        self.assertEqual(manifest["source"], "dev")
        self.assertIn("已部署  domain-git.cjs", out)
        self.assertRegex(out, r"主进程域 git：已热加载为第 2 代（事务 gen-\d{8}-\d{6}-[0-9a-f]{6}，同 PID 4242，用时 \d+ms）")
        self.assertLess(out.index("已部署  domain-git.cjs"), out.index("已热加载为第 2 代"))
        self.assertNotIn("主进程模块 domain-git.cjs", out, "域文件有自己的证据，不落「按行为验证」那一档")
        self.assertIn("收尾：全部完成", out)
        self.assertEqual(sorted(p.name for p in self.run.glob(".pre-h4-*")), sorted(p.name for p in self.run.glob(".pre-h4-*")))
        self.assertEqual(len(list(self.run.glob(".pre-h4-*-domain-git.cjs"))), 1, "域文件照常备份")
        report = json.loads(report_path.read_text(encoding="utf-8"))
        self.assertEqual(report["schema_version"], "deploy-hot-report/1")
        self.assertTrue(report["supervisor_live"])
        self.assertEqual(report["bootstrap_domains"], {"git": ["domain-git.cjs"], "duo": [DUO_A, DUO_B]})
        row = report["domains"][0]
        self.assertEqual(row["schema_version"], "main-hot-evidence/1")
        self.assertEqual(row["result"], "HOT_LOADED")
        self.assertEqual((row["pid_before"], row["pid_after"], row["boot_identity_equal"]), (4242, 4242, True))
        self.assertEqual((row["active_generation_before"], row["active_generation_after"]), (1, 2))
        self.assertEqual(row["deployed_digest"], row["active_digest"])
        self.assertEqual((row["closure_verified"], row["health_verified"]), (True, True))
        self.assertEqual(row["behavior_probe"]["result"], "PASS")
        self.assertIsNone(row["document_epoch_equal"])
        self.assertEqual(row["resource_counts"]["old_generation_remaining"], IDLE)
        self.assertEqual(row["marker_ack"]["result"], "NONE")
        self.assertIsInstance(row["ready_to_active_ms"], int)
        self.assertTrue(row["limitations"])
        self.assertEqual(report["files"], [{"name": "domain-git.cjs", "action": "deploy", "group": "git", "auto": False,
                                            "closure": None, "origin": None, "verify": "not-applicable",
                                            "state": "ok"}])
        self.assertEqual((report["failed"], report["blocked"], report["exit_code"]), ([], [], 0))
        self.assertGreaterEqual(len(seen[0]), 2, "部署前读一次证据判活，发布后再读证据等结论")

    def test_no_running_supervisor_deploys_files_but_publishes_no_manifest(self):
        baselines = self.seed("domain-git.cjs")
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"], baselines=baselines,
                               read=lambda run_dir: None, alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        self.assertEqual(self.runtime_bytes("domain-git.cjs"), NEW)
        self.assertEqual(self.ready_manifests(), [], "没有监督核：不发清单")
        self.assertFalse((self.run / ".main-gen" / "evidence.json").exists(), "也不伪造监督核证据")
        self.assertIn("没有运行中的主进程监督核，不发布就绪清单", out)
        self.assertIn("ZCode 启动时装配", out)
        self.assertNotIn("已热加载", out)
        # 证据还在、但写它的进程已经不在：同样按「没有运行中的监督核」处理
        _write(self.run, "domain-git.cjs", BASE)
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"], baselines=baselines,
                               read=lambda run_dir: self.evidence_before(), alive=lambda pid: False)
        self.assertEqual(code, 0, out)
        self.assertEqual(self.ready_manifests(), [])

    def test_a_rejected_candidate_fails_the_run_and_says_why(self):
        baselines = self.seed("domain-git.cjs")
        for outcome in ("REJECTED", "ROLLED_BACK", "DEFERRED_BUSY", "WAITING_FILES"):
            with self.subTest(outcome=outcome):
                _write(self.run, "domain-git.cjs", BASE)
                report_path = Path(self._tmp.name) / "report.json"
                code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs", "--report-json", str(report_path)],
                                       baselines=baselines, read=self.reader(self.evidence_before(), outcome=outcome), alive=lambda pid: True)
                self.assertEqual(code, 1, out)
                self.assertIn(f"主进程域 git：没有热加载（{outcome}：", out)
                self.assertIn("旧代继续服务", out)
                self.assertIn("失败 1，受阻 0", out)
                row = json.loads(report_path.read_text(encoding="utf-8"))["domains"][0]
                self.assertEqual(row["result"], outcome)
                self.assertEqual(row["behavior_probe"]["result"], "FAIL" if outcome in ("REJECTED", "ROLLED_BACK") else "NOT_RUN")
                self.assertEqual(row["active_generation_after"], 1)

    def test_missing_evidence_is_a_failure_unless_the_caller_opted_out_of_waiting(self):
        baselines = self.seed("domain-git.cjs")
        code, out = self._main(["--reason", "h4", "--wait", "1", "--files", "domain-git.cjs"], baselines=baselines,
                               read=self.reader(self.evidence_before(), outcome=None), alive=lambda pid: True)
        self.assertEqual(code, 1, out)
        self.assertIn("等了 1 秒没有取到监督核对这次事务的结论", out)
        self.assertIn("按失败计", out)
        self.assertEqual(self.ready_manifests(), ["git.json"], "清单已发布：监督核在之后的节拍还会核对它")
        _write(self.run, "domain-git.cjs", BASE)
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"], baselines=baselines,
                               read=self.reader(self.evidence_before(), outcome=None), alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        self.assertIn("没有等证据（--wait 0）", out)

    def test_a_group_is_published_only_after_every_file_landed(self):
        baselines = self.seed(DUO_A, DUO_B)
        broken = lambda path, name, node="node": (False, "SyntaxError: boom") if name == DUO_B else (True, "")   # noqa: E731
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", DUO_A, DUO_B], baselines=baselines, check=broken,
                               read=self.reader(self.evidence_before({"duo": _group_row_files([DUO_A, DUO_B])})), alive=lambda pid: True)
        self.assertEqual(code, 1, out)
        self.assertEqual(self.runtime_bytes(DUO_A), NEW, "先写的文件照常落地")
        self.assertEqual(self.runtime_bytes(DUO_B), BASE)
        self.assertEqual(self.ready_manifests(), [], "有文件没写成功：不发布清单，半组不会被加载")
        self.assertIn(f"主进程域 duo：{DUO_B} 没有写成功，没有发布就绪清单", out)
        # 对照：两个都写成功才发布，清单列全组两份文件
        _write(self.run, DUO_A, BASE)
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", DUO_A, DUO_B], baselines=baselines,
                               read=self.reader(self.evidence_before({"duo": _group_row_files([DUO_A, DUO_B])})), alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        manifest = json.loads((self.run / ".main-gen" / "ready" / "duo.json").read_text(encoding="utf-8"))
        self.assertEqual([item["name"] for item in manifest["files"]], [DUO_A, DUO_B], "按引导层登记顺序列全组")

    def test_a_blocked_closure_deploys_nothing_of_the_group(self):
        self.seed(DUO_A)
        _write(self.work, DUO_B, b"console.log('new b');\n")
        _write(self.run, DUO_B, FOREIGN)   # 兄弟文件被别人热修过：受保护
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", DUO_A],
                               baselines={DUO_A: [BASE]}, read=self.reader(self.evidence_before({"duo": _group_row_files([DUO_A, DUO_B])})),
                               alive=lambda pid: True)
        self.assertEqual(code, 1, out)
        self.assertIn(f"闭包不全  {DUO_A}：同组的 {DUO_B} 受保护、缺失、冲突、分片错误或未登记，整组不部署", out)
        self.assertEqual((self.run / DUO_A).read_bytes(), BASE)
        self.assertEqual((self.run / DUO_B).read_bytes(), FOREIGN)
        self.assertFalse((self.run / ".main-gen").exists())
        self.assertNotIn("plugin-runtime.lock", [p.name for p in self.run.iterdir()], "没有域文件要写就不取同步锁")

    def test_named_sibling_completes_the_closure_automatically(self):
        baselines = self.seed(DUO_A, DUO_B)
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", DUO_A], baselines=baselines,
                               read=self.reader(self.evidence_before({"duo": _group_row_files([DUO_A, DUO_B])})), alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        self.assertEqual((self.runtime_bytes(DUO_B), self.runtime_bytes(DUO_A)), (NEW, NEW))
        self.assertIn("待部署  " + DUO_B + "（同组补齐）", out)
        self.assertEqual(self.ready_manifests(), ["duo.json"])

    def test_an_identical_sibling_is_still_listed_in_the_manifest(self):
        # 监督核要求清单列出全组登记文件：没变的兄弟文件不重写，但必须在清单里（按引导层登记顺序）
        _write(self.work, DUO_A, NEW)
        _write(self.run, DUO_A, BASE)
        _write(self.work, DUO_B, BASE)
        _write(self.run, DUO_B, BASE)
        before = os.stat(self.run / DUO_B)
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", DUO_A], baselines={DUO_A: [BASE]},
                               read=self.reader(self.evidence_before({"duo": _group_row_files([DUO_A, DUO_B])})), alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        self.assertIn("相同    " + DUO_B + "（同组补齐）", out)
        manifest = json.loads((self.run / ".main-gen" / "ready" / "duo.json").read_text(encoding="utf-8"))
        self.assertEqual([(item["name"], item["sha256"]) for item in manifest["files"]],
                         [(DUO_A, hashlib.sha256(NEW).hexdigest()), (DUO_B, hashlib.sha256(BASE).hexdigest())])
        after = os.stat(self.run / DUO_B)
        self.assertEqual((after.st_mtime_ns, after.st_ino), (before.st_mtime_ns, before.st_ino), "没变的兄弟文件不重写")
        self.assertEqual(list(self.run.glob(".pre-h4-*-" + DUO_B)), [], "也不留备份")

    def test_a_running_bootstrap_with_another_group_file_set_gets_no_manifest(self):
        baselines = self.seed(DUO_A, DUO_B)
        before = self.evidence_before({"duo": _group_row(DUO_A, "boot-digest")})   # 运行中的引导层：duo 只登记 DUO_A
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", DUO_A], baselines=baselines, read=lambda run_dir: before,
                               alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        self.assertEqual(self.runtime_bytes(DUO_A), NEW)
        self.assertEqual(self.ready_manifests(), [], "清单发出去也会被当前进程拒掉：不发布")
        self.assertIn("运行中的引导层登记的组文件集与磁盘上的不同", out)
        self.assertIn("完全重启后生效", out)

    def test_a_busy_sync_lock_means_nothing_is_written(self):
        baselines = self.seed("domain-git.cjs")
        real_lock = deploy_hot.file_lock

        def busy_sync_lock(path, *args, **kwargs):   # 只让整包可信同步那把锁忙：部署锁照常取得
            if Path(path).name == "plugin-runtime.lock":
                raise deploy_hot.FileLockBusy("runtime lock is busy")
            return real_lock(path, *args, **kwargs)
        busy = mock.patch.object(deploy_hot, "file_lock", busy_sync_lock)
        with busy:
            code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"], baselines=baselines,
                                   read=lambda run_dir: self.evidence_before(), alive=lambda pid: True)
        self.assertEqual(code, 1, out)
        self.assertEqual(self.runtime_bytes("domain-git.cjs"), BASE)
        self.assertIn("正被整包可信同步占用", out)
        self.assertIn("这次没有写入任何文件", out)

    def test_a_really_held_plugin_runtime_lock_blocks_the_domain_deploy(self):
        """真实锁演练（D3）：不 mock file_lock，测试进程真实持着运行目录的 plugin-runtime.lock
        （整包可信同步与域部署共用，同一时刻只有一个写入方）⇒ 域部署被挡、退出码 1、运行文件原样、
        就绪清单不发；锁一放，同一条部署命令照常走完。"""
        baselines = self.seed("domain-git.cjs")
        with deploy_hot.file_lock(self.run / "plugin-runtime.lock", timeout=0.0):
            code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"], baselines=baselines,
                                   read=lambda run_dir: self.evidence_before(), alive=lambda pid: True)
        self.assertEqual(code, 1, out)
        self.assertEqual(self.runtime_bytes("domain-git.cjs"), BASE, "锁被整包同步占着：域文件一个字节都没写")
        self.assertEqual(self.ready_manifests(), [], "也不发就绪清单")
        self.assertIn("正被整包可信同步占用", out)
        self.assertIn("这次没有写入任何文件", out)
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"], baselines=baselines,
                               read=self.reader(self.evidence_before()), alive=lambda pid: True)
        self.assertEqual(code, 0, "锁释放后同一条部署照常完成\n" + out)
        self.assertEqual(self.runtime_bytes("domain-git.cjs"), NEW)

    def test_a_busy_deploy_lock_means_nothing_is_written(self):
        """另一会话的 deploy_hot 占着部署锁：不冒充整包同步占用，提示里点明是部署锁。"""
        baselines = self.seed("domain-git.cjs")
        busy = mock.patch.object(deploy_hot, "file_lock", side_effect=deploy_hot.FileLockBusy("deploy lock is busy"))
        with busy:
            code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"], baselines=baselines,
                                   read=lambda run_dir: self.evidence_before(), alive=lambda pid: True)
        self.assertEqual(code, 1, out)
        self.assertEqual(self.runtime_bytes("domain-git.cjs"), BASE)
        self.assertIn("另一个部署正占着部署锁", out)
        self.assertIn("这次没有写入任何文件", out)
        self.assertNotIn("整包可信同步占用", out)

    def test_lock_is_released_before_waiting_for_evidence(self):
        baselines = self.seed("domain-git.cjs")
        reads = []
        inner = self.reader(self.evidence_before())

        def read(run_dir):
            reads.append(1)
            if len(reads) > 1:   # 第一次是部署前判活（本来就在取锁之前）；之后是等证据
                # 同步锁此刻必须能被别的写入方立刻拿到：等证据（最长 90 秒）不能挡住整包可信同步
                with deploy_hot.file_lock(Path(run_dir) / "plugin-runtime.lock", timeout=0.0):
                    pass
            return inner(run_dir)
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"], baselines=baselines,
                               read=read, alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        self.assertEqual(len(reads), 2)

    def test_dry_run_writes_nothing_in_the_runtime_directory(self):
        baselines = self.seed("domain-git.cjs")
        report_path = Path(self._tmp.name) / "report.json"
        code, out = self._main(["--dry-run", "--files", "domain-git.cjs", "--report-json", str(report_path)],
                               baselines=baselines, read=lambda run_dir: self.evidence_before(), alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        self.assertIn("待部署  domain-git.cjs", out)
        self.assertIn("运行中的监督核 PID 4242：写完后发布就绪清单并等证据", out)
        self.assertFalse((self.run / ".main-gen").exists())
        self.assertNotIn("plugin-runtime.lock", [p.name for p in self.run.iterdir()], "dry-run 不取锁")
        self.assertEqual(sorted(p.name for p in self.run.iterdir()), ["domain-git.cjs", "inject-main.cjs"])
        report = json.loads(report_path.read_text(encoding="utf-8"))
        self.assertTrue(report["dry_run"])
        self.assertEqual(report["domains"], [])
        self.assertEqual(report["files"][0]["action"], "deploy")

    def test_audit_reports_a_registered_domain_file_that_is_missing(self):
        code, out = self._main(["--audit"])
        self.assertEqual(code, 1, out)
        self.assertIn("业务域 git 登记的文件缺失或不是常规文件（整组不可装配）", out)
        self.assertIn("domain-git.cjs", out)
        for name in ("domain-git.cjs", DUO_A, DUO_B):
            _write(self.run, name, BASE)
        code, out = self._main(["--audit"])
        self.assertEqual(code, 0, out)
        self.assertIn("闭包自检：通过", out)

    def test_an_unsupported_bootstrap_is_reported_and_blocks_only_named_domain_files(self):
        (self.run / "inject-main.cjs").unlink()
        baselines = self.seed("overlay.js", "domain-git.cjs")
        code, out = self._main(["--reason", "h4", "--wait", "0"], baselines=baselines)
        self.assertEqual(code, 0, out)
        self.assertIn("引导层不支持 domain-git.cjs", out)
        self.assertEqual(self.runtime_bytes("overlay.js"), NEW)
        self.assertEqual(self.runtime_bytes("domain-git.cjs"), BASE)
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"], baselines=baselines)
        self.assertEqual(code, 1, out)
        self.assertIn("引导层不支持 domain-git.cjs", out)

    def test_a_file_deployed_from_this_work_tree_can_be_deployed_again_without_a_baseline(self):
        # 改完再部署是常态：运行目录里是本工作目录上次经本工具写进去的字节时，不必先提交成基线
        _write(self.work, "domain-git.cjs", NEW)
        _write(self.run, "domain-git.cjs", BASE)
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"],
                               baselines={"domain-git.cjs": [BASE]}, read=lambda run_dir: None, alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        ledger = deploy_hot.read_origin(self.run)
        self.assertEqual(ledger, {str(self.work): {"at": mock.ANY, "files": {
            "domain-git.cjs": {"sha256": hashlib.sha256(NEW).hexdigest(), "transaction": None, "at": mock.ANY}}}})
        _write(self.work, "domain-git.cjs", b"console.log('third');\n")
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"],
                               baselines={}, read=lambda run_dir: None, alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        self.assertIn("待部署  domain-git.cjs（运行目录里是本工作目录上次经本工具部署的字节，可覆盖）", out)
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), b"console.log('third');\n")
        self.assertEqual(sorted(q.name for q in (self.run / ".main-gen").iterdir()), ["deploy-origin.json"], "协议目录里只有来源账")

    def test_bytes_from_another_work_tree_a_sync_or_a_hand_edit_stay_protected(self):
        cases = (("手工热修或整包同步写进去的", None), ("别的工作目录经本工具部署的", "/elsewhere/other-worktree"))
        for label, other_tree in cases:
            with self.subTest(label=label):
                _write(self.work, "domain-git.cjs", NEW)
                _write(self.run, "domain-git.cjs", BASE)
                ledger = self.run / ".main-gen" / "deploy-origin.json"
                if ledger.exists():
                    ledger.unlink()
                code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"],
                                       baselines={"domain-git.cjs": [BASE]}, read=lambda run_dir: None, alive=lambda pid: True)
                self.assertEqual(code, 0, out)
                _write(self.run, "domain-git.cjs", FOREIGN)
                if other_tree:
                    deploy_hot.record_origin(self.run, other_tree, {"domain-git.cjs": hashlib.sha256(FOREIGN).hexdigest()}, "tx-o")
                _write(self.work, "domain-git.cjs", b"console.log('next');\n")
                code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"],
                                       baselines={}, read=lambda run_dir: None, alive=lambda pid: True)
                self.assertEqual(code, 1, out)
                self.assertIn("受保护  domain-git.cjs", out)
                self.assertNotIn("可覆盖", out)
                self.assertEqual((self.run / "domain-git.cjs").read_bytes(), FOREIGN, "不是本工作目录写的字节：不动")

    def test_a_sibling_deployed_from_this_work_tree_completes_the_closure(self):
        previous = b"console.log('b2');\n"
        _write(self.work, DUO_A, b"console.log('a3');\n")
        _write(self.run, DUO_A, BASE)
        _write(self.work, DUO_B, b"console.log('b3');\n")
        _write(self.run, DUO_B, previous)   # 上次从本工作目录部署的（不是任何基线）
        deploy_hot.record_origin(self.run, self.work, {DUO_B: hashlib.sha256(previous).hexdigest()}, "tx-b2")
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", DUO_A],
                               baselines={DUO_A: [BASE]}, read=lambda run_dir: None, alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        self.assertEqual((self.run / DUO_B).read_bytes(), b"console.log('b3');\n")
        self.assertIn(f"待部署  {DUO_B}（同组补齐）（运行目录里是本工作目录上次经本工具部署的字节，可覆盖）", out)

    def test_a_ledger_entry_of_another_work_tree_alone_does_not_make_bytes_ours(self):
        # 账里只有别的工作目录的条目、且它记的正是运行目录现在的字节：对本次（另一个工作目录）仍然受保护
        _write(self.work, "domain-git.cjs", NEW)
        _write(self.run, "domain-git.cjs", FOREIGN)
        deploy_hot.record_origin(self.run, "/elsewhere/other-worktree", {"domain-git.cjs": hashlib.sha256(FOREIGN).hexdigest()}, "tx-o")
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"],
                               baselines={}, read=lambda run_dir: None, alive=lambda pid: True)
        self.assertEqual(code, 1, out)
        self.assertIn("受保护  domain-git.cjs", out)
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), FOREIGN)
        self.assertEqual(deploy_hot.own_deployments(deploy_hot.read_origin(self.run), self.work), {})

    def test_a_file_that_failed_to_land_is_not_recorded_as_ours(self):
        # 兄弟文件在写入前被别处改写（race）：它没落地，账里不能记它——否则下次会把别人写的字节当成自己的覆盖掉
        _write(self.work, DUO_A, b"console.log('a2');\n")
        _write(self.run, DUO_A, BASE)
        _write(self.work, DUO_B, b"console.log('b2');\n")
        _write(self.run, DUO_B, BASE)

        def racing_check(path, name, node="node"):
            if name == DUO_B:
                _write(self.run, DUO_B, FOREIGN)   # 甄别之后、写入之前，别处改写了运行文件
            return True, ""
        code, out = self._main(["--reason", "h4", "--wait", "0", "--files", DUO_A, DUO_B], check=racing_check,
                               baselines={DUO_A: [BASE], DUO_B: [BASE]}, read=lambda run_dir: None, alive=lambda pid: True)
        self.assertEqual(code, 1, out)
        self.assertIn(f"失败    {DUO_B}：运行文件在甄别之后被别处改写", out)
        self.assertEqual(sorted(deploy_hot.read_origin(self.run)[str(self.work)]["files"]), [DUO_A], "只记真正落地的文件")
        code, out = self._main(["--dry-run", "--files", DUO_A, DUO_B], baselines={})
        self.assertEqual(code, 1, out)
        self.assertIn(f"受保护  {DUO_B}：", out, "没落地的字节不进账：别处写的仍按来源保护")
        self.assertEqual((self.run / DUO_B).read_bytes(), FOREIGN)

    def test_a_ledger_failure_is_reported_and_does_not_fail_the_deploy(self):
        baselines = self.seed("domain-git.cjs")
        with mock.patch.object(deploy_hot, "record_origin", side_effect=OSError("disk full")):
            code, out = self._main(["--reason", "h4", "--wait", "0", "--files", "domain-git.cjs"], baselines=baselines,
                                   read=lambda run_dir: None, alive=lambda pid: True)
        self.assertEqual(code, 0, out)
        self.assertIn("部署来源账没有写成（disk full）", out)
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), NEW)


    def test_domain_backups_are_recognized_by_the_pruner(self):
        self.assertEqual(deploy_hot.parse_backup_name(".pre-h4-20261207-120000-domain-git.cjs"),
                         ("domain-git.cjs", "20261207-120000"))
        self.assertIn("domain-git.cjs", deploy_hot.backup_targets())


# 端到端夹具：在真 node 进程里跑真实的 main-supervisor.cjs（真 fs、真定时器、真证据文件），
# 每 200ms tick 一次模拟热更节拍；看到 <运行目录>/stop 就收尾退出
SUPERVISOR_HARNESS = r"""
"use strict";
const { createMainRuntime } = require(process.argv[2]);
const here = process.argv[3], fs = require("fs");
const rt = createMainRuntime({
  here, fs, compile: (text, name) => new Function("module", "exports", "__dirname", "__filename", "require", "__zusageBind",
    text + "\n//# sourceURL=" + name),
  services: { LOG() {} }, identity: () => ({ pid: process.pid, startedAt: 1 }),
  groups: [{ id: "git", files: ["domain-git.cjs"], services: ["LOG"], drainMs: 200 }],
});
rt.boot();
const timer = setInterval(() => {
  if (fs.existsSync(require("path").join(here, "stop"))) { clearInterval(timer); rt.shutdown(); return; }
  rt.tick();
}, 200);
"""
E2E_BOOTSTRAP = ('const MAIN_DOMAINS = [\n  { id: "git", files: ["domain-git.cjs"], services: ["LOG"], deps: {} },\n];\n').encode("utf-8")


def _e2e_domain(cap, healthy=True):
    return ('"use strict";\nconst { LOG } = __zusageBind(module);\nconst CAP = %d;\n'
            'function parse(n) { return Math.min(n, CAP); }\n'
            'module.exports = { id: "git", abi: 1, dependencies: [], stateVersion: 1,\n'
            '  create() { return { activate(scope) {}, health() { return { ok: %s }; }, api: { parse } }; } };\n'
            % (cap, "true" if healthy else "false")).encode("utf-8")


@unittest.skipUnless(shutil.which("node"), "需要 node")
class DeployHotDomainSupervisorE2ETests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.work, self.run = Path(self._tmp.name) / "work", Path(self._tmp.name) / "runtime"
        self.work.mkdir()
        self.run.mkdir()
        patcher = mock.patch.object(deploy_hot, "ROOT", self.work)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(_forget_deploy_lock, self.run)
        _write(self.run, "inject-main.cjs", E2E_BOOTSTRAP)
        _write(self.run, "domain-git.cjs", _e2e_domain(60))
        script = _write(Path(self._tmp.name), "supervisor-harness.cjs", SUPERVISOR_HARNESS.encode("utf-8"))
        self.proc = subprocess.Popen(["node", str(script), str(ROOT / "main-supervisor.cjs"), str(self.run)],
                                     stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     creationflags=deploy_hot._NO_WINDOW)
        self.addCleanup(self._stop)
        self.evidence_path = self.run / ".main-gen" / "evidence.json"
        deadline = time.time() + 20
        while not self.evidence_path.is_file() and time.time() < deadline and self.proc.poll() is None:
            time.sleep(0.05)
        self.assertTrue(self.evidence_path.is_file(), "监督核没有落盘证据：" + self._stderr())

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

    def deploy(self, data, *extra):
        _write(self.work, "domain-git.cjs", data)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = deploy_hot.main(["--reason", "e2e", "--wait", "15", "--files", "domain-git.cjs", *extra],
                                   run_dir=self.run, baseline_of=lambda name: [_e2e_domain(60)], check=_ok_check,
                                   evidence=lambda node, port: (False, "e2e 不取证渲染端"), pids=lambda: None)
        return code, out.getvalue()

    def test_a_domain_file_is_hot_loaded_by_the_real_supervisor_in_the_same_process(self):
        before = json.loads(self.evidence_path.read_text(encoding="utf-8"))
        self.assertEqual((before["groups"]["git"]["generation"], before["groups"]["git"]["state"]), (1, "ACTIVE"))
        report_path = Path(self._tmp.name) / "report.json"
        code, out = self.deploy(_e2e_domain(61), "--report-json", str(report_path))
        self.assertEqual(code, 0, out)
        self.assertRegex(out, r"主进程域 git：已热加载为第 2 代（事务 gen-\S+，同 PID %d，用时 \d+ms）" % self.proc.pid)
        after = json.loads(self.evidence_path.read_text(encoding="utf-8"))
        git = after["groups"]["git"]
        self.assertEqual((git["generation"], git["state"], git["source"]), (2, "ACTIVE", "dev"))
        self.assertEqual(after["runtimeInstanceId"], before["runtimeInstanceId"], "同一个监督核实例：没有重启")
        self.assertEqual(after["identity"], before["identity"])
        self.assertEqual(git["lastOutcome"]["oldResources"], IDLE, "旧代资源全部回收")
        self.assertEqual(git["resources"], IDLE, "新代在用资源从零起")
        self.assertFalse((self.run / ".main-gen" / "ready" / "git.json").exists(), "清单提交后消费掉")
        snapshot = self.run / ".main-gen" / "git" / git["transactionId"]
        self.assertEqual((snapshot / "domain-git.cjs").read_bytes(), _e2e_domain(61), "提交的代留有快照")
        row = json.loads(report_path.read_text(encoding="utf-8"))["domains"][0]
        self.assertEqual(row["result"], "HOT_LOADED")
        self.assertEqual((row["pid_before"], row["pid_after"], row["boot_identity_equal"]), (self.proc.pid, self.proc.pid, True))
        self.assertEqual(row["deployed_digest"], row["active_digest"])
        self.assertEqual(row["deployed_digest"], git["digest"], "发布侧算的摘要与监督核一致")
        self.assertTrue(row["closure_verified"] and row["health_verified"])

    def test_a_candidate_failing_its_health_probe_is_rolled_back_and_reported_as_not_loaded(self):
        code, out = self.deploy(_e2e_domain(61, healthy=False))
        self.assertEqual(code, 1, out)
        self.assertIn("主进程域 git：没有热加载（ROLLED_BACK：健康检查未通过", out)
        after = json.loads(self.evidence_path.read_text(encoding="utf-8"))
        self.assertEqual((after["groups"]["git"]["generation"], after["groups"]["git"]["state"]), (1, "ACTIVE"))
        self.assertEqual(after["groups"]["git"]["lastOutcome"]["state"], "ROLLED_BACK")
        self.assertIn("健康检查未通过", after["groups"]["git"]["lastOutcome"]["reason"], "原因取自监督核自己的结论")
        # 被回退的这次部署留在盘上，但进程用的是第 1 代：再部署一份好的，代际号继续往前走
        code, out = self.deploy(_e2e_domain(62))
        self.assertEqual(code, 0, out)
        # 健康检查在切换之后才做：被回退的候选已经领了第 2 代，号不复用，修好的这份是第 3 代
        self.assertIn("已热加载为第 3 代", out)
        self.assertEqual(json.loads(self.evidence_path.read_text(encoding="utf-8"))["groups"]["git"]["generation"], 3)


class DeployHotDomainHelpersTests(unittest.TestCase):
    def test_domain_outcome_matches_the_transaction(self):
        row = {"state": "ACTIVE", "transactionId": "tx-1", "pending": None, "lastOutcome": None}
        self.assertEqual(deploy_hot.domain_outcome({"groups": {"git": row}}, "git", "tx-1"), "ACTIVE")
        self.assertIsNone(deploy_hot.domain_outcome({"groups": {"git": row}}, "git", "tx-2"))
        rejected = {"state": "ACTIVE", "transactionId": "boot", "pending": None,
                    "lastOutcome": {"state": "REJECTED", "transactionId": "tx-2"}}
        self.assertEqual(deploy_hot.domain_outcome({"groups": {"git": rejected}}, "git", "tx-2"), "REJECTED")
        waiting = {"state": "WAITING_FILES", "transactionId": "boot", "pending": {"state": "WAITING_FILES", "transactionId": "tx-3"},
                   "lastOutcome": None}
        self.assertEqual(deploy_hot.domain_outcome({"groups": {"git": waiting}}, "git", "tx-3"), "WAITING_FILES")
        draining = {"state": "DRAINING", "transactionId": "tx-4", "pending": None, "lastOutcome": None}
        self.assertIsNone(deploy_hot.domain_outcome({"groups": {"git": draining}}, "git", "tx-4"), "瞬态不算结论")
        for bad in (None, {}, {"groups": {}}, {"groups": {"git": "x"}}, [1]):
            self.assertIsNone(deploy_hot.domain_outcome(bad, "git", "tx-1"))

    def test_manifest_digest_follows_the_supervisor_algorithm(self):
        manifest = {"files": [{"name": "a.cjs", "sha256": "1" * 64}, {"name": "b.cjs", "sha256": "2" * 64}]}
        joined = "a.cjs\0" + "1" * 64 + "\n" + "b.cjs\0" + "2" * 64
        self.assertEqual(deploy_hot.manifest_digest(manifest), hashlib.sha256(joined.encode("utf-8")).hexdigest())
        self.assertIsNone(deploy_hot.manifest_digest(None))

    def test_git_baselines_never_flashes_a_console_window(self):
        # 受保护甄别会起 git（本脚本常由会话或钩子在无控制台的环境里调用）：每一次子进程都带 CREATE_NO_WINDOW
        seen = []

        def fake_run(cmd, **kwargs):
            seen.append(kwargs.get("creationflags"))
            return mock.Mock(stdout=b"abc" if "show" in cmd else b"0" * 40 + b"\n", returncode=0)

        deploy_hot._git_repo_consts.clear()   # 仓库级记忆化不参与本用例计数（单独有钉子）
        with mock.patch.object(deploy_hot.subprocess, "run", side_effect=fake_run):
            versions = deploy_hot.git_baselines("overlay.js", repo="D:/nowhere")
        self.assertEqual(len(seen), 6, "HEAD 与远端各一次 rev-parse、merge-base 与三次 show")
        self.assertEqual(set(seen), {deploy_hot._NO_WINDOW})
        self.assertEqual(versions, [b"abc"] * 3, "HEAD、远端 main 与 merge-base 三份字节")

    def test_process_alive(self):
        self.assertTrue(deploy_hot.process_alive(os.getpid()))
        child = subprocess.Popen([sys.executable, "-c", "pass"])
        child.wait()
        self.assertFalse(deploy_hot.process_alive(child.pid))

    def test_live_supervisor_needs_evidence_with_a_live_pid(self):
        self.assertIsNone(deploy_hot.live_supervisor(Path(sys.argv[0]).parent / "nowhere"))
        with mock.patch.object(deploy_hot, "_read_gen_evidence", return_value=None):
            self.assertIsNone(deploy_hot.live_supervisor(Path(".")))
        dead = {"identity": {"pid": 1}}
        with mock.patch.object(deploy_hot, "_read_gen_evidence", return_value=dead):
            self.assertIsNone(deploy_hot.live_supervisor(Path("."), alive=lambda pid: False))
            self.assertEqual(deploy_hot.live_supervisor(Path("."), alive=lambda pid: True), dead)
        for identity in (None, {"pid": 0}, {"pid": True}, {"pid": "12"}):
            with mock.patch.object(deploy_hot, "_read_gen_evidence", return_value={"identity": identity}):
                self.assertIsNone(deploy_hot.live_supervisor(Path("."), alive=lambda pid: True), identity)

    def test_origin_ledger_keeps_the_latest_bytes_per_file_and_a_bounded_number_of_work_trees(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        run = Path(tmp.name) / "runtime"
        run.mkdir()
        self.assertEqual(deploy_hot.read_origin(run), {}, "没有账")
        (run / ".main-gen").mkdir()
        _write(run, ".main-gen/deploy-origin.json", b"[1, 2]")
        self.assertEqual(deploy_hot.read_origin(run), {}, "不是对象：不采信")
        _write(run, ".main-gen/deploy-origin.json", b"{ not json")
        self.assertEqual(deploy_hot.read_origin(run), {})
        first_tree = Path(tmp.name) / "first"
        first = deploy_hot.record_origin(run, first_tree, {"domain-git.cjs": "a" * 64}, "tx-1", now=100)
        self.assertEqual(first, {str(first_tree): {"at": 100, "files": {
            "domain-git.cjs": {"sha256": "a" * 64, "transaction": "tx-1", "at": 100}}}})
        self.assertEqual(deploy_hot.read_origin(run), first)
        deploy_hot.record_origin(run, first_tree, {"domain-git.cjs": "b" * 64, "domain-x.cjs": "c" * 64}, "tx-2", now=200)
        row = deploy_hot.read_origin(run)[str(first_tree)]
        self.assertEqual((row["at"], sorted(row["files"])), (200, ["domain-git.cjs", "domain-x.cjs"]))
        self.assertEqual(row["files"]["domain-git.cjs"], {"sha256": "b" * 64, "transaction": "tx-2", "at": 200}, "同一文件只留最新")
        for index in range(deploy_hot.ORIGIN_MAX_WORK_DIRS + 1):   # 超出上限：最久没部署的工作目录先丢
            deploy_hot.record_origin(run, Path(tmp.name) / f"w{index}", {"domain-git.cjs": "d" * 64}, "tx", now=300 + index)
        ledger = deploy_hot.read_origin(run)
        self.assertEqual(len(ledger), deploy_hot.ORIGIN_MAX_WORK_DIRS)
        # 连第一次那棵共 10 棵：最久没部署的两棵（first=200、w0=300）先丢
        self.assertEqual(sorted(ledger), sorted(str(Path(tmp.name) / f"w{index}") for index in range(1, deploy_hot.ORIGIN_MAX_WORK_DIRS + 1)))
        self.assertEqual(sorted(q.name for q in (run / ".main-gen").iterdir()), ["deploy-origin.json"], "原子写不留临时文件")
        self.assertEqual(deploy_hot.own_deployments(ledger, Path(tmp.name) / "w1"),
                         ledger[str(Path(tmp.name) / "w1")]["files"])
        for bad in (None, {}, {"/nowhere": "x"}, {"/nowhere": {"files": "x"}}):
            self.assertEqual(deploy_hot.own_deployments(bad, Path(tmp.name) / "w1"), {})
        only_other = {"/elsewhere/tree": {"at": 9, "files": {"domain-git.cjs": {"sha256": "e" * 64}}}}
        self.assertEqual(deploy_hot.own_deployments(only_other, Path(tmp.name) / "w1"), {}, "账里只有别的工作目录：不是自己的")
        digest = hashlib.sha256(b"bytes").hexdigest()
        self.assertTrue(deploy_hot.deployed_from_here("domain-git.cjs", b"bytes", {"domain-git.cjs": {"sha256": digest}}))
        self.assertFalse(deploy_hot.deployed_from_here("domain-git.cjs", b"bytes", {"domain-git.cjs": {"sha256": "0" * 64}}))
        self.assertFalse(deploy_hot.deployed_from_here("domain-git.cjs", None, {"domain-git.cjs": {"sha256": digest}}))
        self.assertFalse(deploy_hot.deployed_from_here("domain-git.cjs", b"bytes", {"domain-git.cjs": "x"}))
        self.assertFalse(deploy_hot.deployed_from_here("domain-git.cjs", b"bytes", {}))
        self.assertIsNone(deploy_hot.origin_sha256(None))


    def test_marker_state(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        run = Path(tmp.name)
        self.assertEqual(deploy_hot.marker_state(run, ["a.cjs"]), ("NONE", []))
        marker = _write(run, deploy_hot.RESTART_MARKER, b"{ not json")
        self.assertEqual(deploy_hot.marker_state(run, ["a.cjs"]), ("UNREADABLE", []))
        marker.write_text(json.dumps({"hashes": {"a.cjs": "d", "inject-main.cjs": "e"}}), encoding="utf-8")
        self.assertEqual(deploy_hot.marker_state(run, ["a.cjs"]), ("PENDING", ["inject-main.cjs"]))
        self.assertEqual(deploy_hot.marker_state(run, ["b.cjs"]), ("CLEARED", ["a.cjs", "inject-main.cjs"]))
        marker.write_text(json.dumps({"state": "pending-install", "installation": {}}), encoding="utf-8")
        self.assertEqual(deploy_hot.marker_state(run, ["a.cjs"]), ("LEGACY", []))


class DeployHotPycTests(DeployHotHarness, unittest.TestCase):
    """部署 .py 热文件后刷新字节码缓存（2026-12-12）：内核一律 `python -B` 启动，缓存与源码对不上就现场编译
    zusage.py（实测峰值 101MB/加载 140–290ms；读到缓存 29MB/38ms）。此前部署只换源码不刷新缓存。"""

    def _cache_state(self, name="zusage.py"):
        """(缓存文件名, 是否与源码内容匹配)：缓存头里存的是源码内容的哈希（CHECKED_HASH）。"""
        import importlib.util
        import struct
        src = self.run / name
        pyc = Path(importlib.util.cache_from_source(str(src)))
        if not pyc.exists():
            return pyc.name, False
        with open(pyc, "rb") as f:
            _, flags, held = struct.unpack("<4sI8s", f.read(16))
        return pyc.name, flags == 0b11 and held == importlib.util.source_hash(src.read_bytes())

    def _deploy_py(self, baselines=None, config=None, extra=()):
        if config is not None:
            (self.run / "config.json").write_text(json.dumps(config), encoding="utf-8")
        return self._main(["--reason", "pyc", "--files", "zusage.py", *extra], baselines=baselines or {})

    def test_deploying_a_py_file_refreshes_its_bytecode_cache(self):
        _write(self.work, "zusage.py", b"VALUE = 1\n")
        _write(self.run, "zusage.py", b"old base\n")
        name, valid = self._cache_state()
        self.assertFalse(valid, "前提：部署前没有有效缓存")
        code, out = self._deploy_py({"zusage.py": [b"old base\n"]})
        self.assertEqual(code, 0, out)
        name, valid = self._cache_state()
        self.assertRegex(name, r"^zusage\.cpython-\d+\.pyc$")
        self.assertTrue(valid, "部署后缓存与源码匹配")
        self.assertIn("字节码缓存    zusage.py：" + name, out)

    def test_redeploy_invalidates_old_cache_and_refreshes_again(self):
        """内核重新部署后旧缓存必须被新缓存顶掉——这正是此前每次部署之后都退回现场编译的原因。"""
        _write(self.work, "zusage.py", b"VALUE = 1\n")
        self._deploy_py()
        time.sleep(0.01)
        _write(self.work, "zusage.py", b"VALUE = 2\n")
        code, out = self._main(["--reason", "pyc2", "--files", "zusage.py"], baselines={"zusage.py": [b"VALUE = 1\n"]})
        self.assertEqual(code, 0, out)
        _, valid = self._cache_state()
        self.assertTrue(valid, "第二次部署后缓存仍然与源码匹配")

    @staticmethod
    def _cache_line(out):
        line = [x for x in out.splitlines() if x.startswith("字节码缓存    zusage.py：")]
        assert len(line) == 1, out
        return line[0]

    def test_success_says_which_interpreter_built_the_cache(self):
        """成功那一行也写明用的是哪个解释器与缓存标签：对不对得上宿主一眼可见。"""
        _write(self.work, "zusage.py", b"VALUE = 1\n")
        code, out = self._deploy_py(config={"python_path": sys.executable})
        self.assertEqual(code, 0, out)
        line = self._cache_line(out)
        self.assertIn("config.json 的 python_path", line, "用的是配置里的解释器，并且说出来")
        self.assertRegex(line, r"cpython-\d+", "带上缓存标签")

    def test_unusable_config_interpreter_falls_back_to_this_tool_and_says_so(self):
        _write(self.work, "zusage.py", b"VALUE = 1\n")
        code, out = self._deploy_py(config={"python_path": str(self.run / "no-such-python")})
        self.assertEqual(code, 0, out)
        _, valid = self._cache_state()
        self.assertTrue(valid)
        self.assertIn("本工具自己的解释器", self._cache_line(out), "退回了别的解释器要说出来（缓存标签可能对不上宿主）")

    def test_report_marks_the_bytecode_cache_state_per_file(self):
        """机读报告里每个 .py 的 pyc 字段如实：刷新成功 ok、没刷成 stale——否则读报告的脚本会把「没刷新」当成成功。"""
        _write(self.work, "zusage.py", b"VALUE = 1\n")
        ok_path = self.run / "report-ok.json"
        code, out = self._deploy_py(extra=("--report-json", str(ok_path)))
        self.assertEqual(code, 0, out)
        rows = [r for r in json.loads(ok_path.read_text(encoding="utf-8"))["files"] if r["name"] == "zusage.py"]
        self.assertEqual([r.get("pyc") for r in rows], ["ok"], "刷新成功：ok")
        (self.run / "zusage.py").unlink(missing_ok=True)
        _write(self.work, "zusage.py", b"VALUE = 2\n")
        stale_path = self.run / "report-stale.json"
        with mock.patch.object(deploy_hot, "host_python", lambda _run: (None, "找不到能用的 Python 解释器")):
            code, out = self._deploy_py(extra=("--report-json", str(stale_path)))
        self.assertEqual(code, 0, out)
        rows = [r for r in json.loads(stale_path.read_text(encoding="utf-8"))["files"] if r["name"] == "zusage.py"]
        self.assertEqual([r.get("pyc") for r in rows], ["stale"], "没刷成：stale")

    def test_non_string_python_path_in_config_is_ignored(self):
        """config.json 损坏（python_path 不是字符串）：只是不去用它，部署照常走完，不带栈退出。"""
        for bad in (123, ["python"], {"path": "x"}, True):
            with self.subTest(bad=bad):
                (self.run / "zusage.py").unlink(missing_ok=True)   # 每一轮都从「运行目录里没有它」起：前一轮部署的字节不在基线里，会被判受保护
                _write(self.work, "zusage.py", b"VALUE = %d\n" % len(str(bad)))
                code, out = self._deploy_py(config={"python_path": bad})
                self.assertEqual(code, 0, out)
                self.assertNotIn("Traceback", out)
                _, valid = self._cache_state()
                self.assertTrue(valid, "退回本工具的解释器把缓存刷新了")

    def test_dry_run_writes_nothing(self):
        _write(self.work, "zusage.py", b"VALUE = 1\n")
        _write(self.run, "zusage.py", b"old base\n")
        code, out = self._main(["--dry-run", "--reason", "pyc", "--files", "zusage.py"], baselines={"zusage.py": [b"old base\n"]})
        self.assertNotIn("字节码缓存", out)
        self.assertFalse((self.run / "__pycache__").exists(), "干跑不写缓存")

    def test_cache_failure_never_fails_the_deploy(self):
        _write(self.work, "zusage.py", b"VALUE = 1\n")
        _write(self.run, "zusage.py", b"old base\n")
        with mock.patch.object(deploy_hot, "host_python", lambda _run: (None, "找不到能用的 Python 解释器")):
            code, out = self._deploy_py({"zusage.py": [b"old base\n"]})
        self.assertEqual(code, 0, "部署本身照常成功")
        self.assertEqual((self.run / "zusage.py").read_bytes(), b"VALUE = 1\n")
        self.assertIn("缓存没刷新  zusage.py：没有可用的 Python 解释器", out)
        self.assertIn("不影响部署", out)

    def test_refresh_pyc_reports_a_cache_that_does_not_match_the_source(self):
        """缓存写出来了但与源码对不上（时钟/大小异常）必须如实报失败，不能当成刷新成功。"""
        _write(self.run, "zusage.py", b"VALUE = 1\n")
        fake = self.run / "fake-python"   # 一个「编译成功却核对不过」的解释器：什么都不打印、退出码 0
        if os.name == "nt":   # Windows 不认 shebang、也没有 /bin/sh：批处理当替身（同样什么都不打印、退出码 0）
            fake = self.run / "fake-python.cmd"
            fake.write_bytes(b"@exit /b 0\r\n")
        else:
            fake.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            fake.chmod(0o755)
        ok, detail = deploy_hot.refresh_pyc(self.run, "zusage.py", str(fake))
        self.assertFalse(ok)
        self.assertIn("与源码对不上", detail)

    def test_refresh_pyc_reports_compile_failure(self):
        ok, detail = deploy_hot.refresh_pyc(self.run, "no-such.py", sys.executable)
        self.assertFalse(ok)
        self.assertIn("编译失败", detail)

    def test_the_configured_interpreter_is_the_one_actually_invoked(self):
        """用一条路径不同、指向同一个解释器的链接当宿主解释器：只有真读了 config 才会调到它。"""
        _write(self.work, "zusage.py", b"VALUE = 1\n")
        link = self.run / "host-python-link"
        try:
            os.symlink(sys.executable, str(link))
        except (OSError, NotImplementedError):
            # Windows 上建文件符号链接要特权（非管理员、未开开发者模式时 WinError 1314）。硬链接同样是
            # 「路径不同、指向同一个解释器」，本用例要的正是这一点；硬链接也建不了（非 NTFS 临时目录）才跳过。
            try:
                os.link(sys.executable, str(link))
            except OSError as exc:
                self.skipTest("这台机器既建不了符号链接也建不了硬链接：%s" % exc)
            # 硬链接退路的前提：副本得自己起得来（Python 的 DLL 目录不在 PATH 上时，放在别处的硬链接找不到 DLL）。
            # 这里直接探这个链接、不经部署工具——「工具不读 config」正是本用例要抓的缺陷，不能被环境跳过盖住。
            try:
                starts = subprocess.run([str(link), "-B", "-c", "import sys"], capture_output=True, timeout=60).returncode == 0
            except OSError:
                starts = False
            if not starts:
                self.skipTest("解释器硬链接在本机起不来（Python 的 DLL 目录不在 PATH 上等环境限制），验不了「config.json 的解释器被调用」")
        (self.run / "config.json").write_text(json.dumps({"python_path": str(link)}), encoding="utf-8")
        seen = []
        real_run = subprocess.run

        def spy(argv, *a, **k):
            seen.append(list(argv))
            return real_run(argv, *a, **k)

        with mock.patch.object(deploy_hot.subprocess, "run", spy):
            code, out = self._main(["--reason", "pyc", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)
        compile_calls = [a for a in seen if a[1:] and a[1] == "-B" and len(a) == 5 and a[3] == deploy_hot._PYC_CODE.replace("\\n", "\n")]
        self.assertEqual([a[0] for a in compile_calls], [str(link)], "编译用的是 config.json 里的解释器")
        self.assertIn("字节码缓存    zusage.py：", out)

    def _verify(self, src):
        return subprocess.run([sys.executable, "-B", "-c", deploy_hot._PYC_VERIFY, str(src)], capture_output=True, encoding="utf-8").stdout.strip()

    def test_verify_snippet_accepts_a_fresh_cache_and_rejects_a_stale_one(self):
        """核对逻辑单独可执行：刚编译的缓存判有效；源码变了而缓存没跟上判无效（空输出）。"""
        import importlib.util
        import py_compile
        src = _write(self.run, "kmod.py", b"VALUE = 1\n")
        py_compile.compile(str(src), doraise=True, invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH)
        pyc = importlib.util.cache_from_source(str(src))
        self.assertTrue(os.path.exists(pyc))
        self.assertEqual(self._verify(src), pyc)
        src.write_bytes(b"VALUE = 2\n")   # 重新部署了源码、缓存没刷新：长度相同、同一秒内——按「时间＋大小」会误判有效
        self.assertEqual(self._verify(src), "", "源码内容变了：即使同秒同长也必须判无效")


@unittest.skipUnless(shutil.which("git"), "需要 git")
class DeployHotParallelUnionTests(unittest.TestCase):
    """并行多任务防撞车测试：同目录实时拼接、全热文件来源账二次覆盖、跨 worktree 三方合并叠加、
    老分叉演进到 main 对称性、真冲突拦截与已删除旧 worktree 的 --drop-stale-origins 接管。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.base_dir = Path(self._tmp.name)
        self.repo = self.base_dir / "main-repo"
        self.run = self.base_dir / "runtime"
        self.addCleanup(_forget_deploy_lock, self.run)
        self.repo.mkdir()
        self.run.mkdir()
        self._git(self.repo, "init", "-b", "main")
        self._git(self.repo, "config", "user.email", "test@example.com")
        self._git(self.repo, "config", "user.name", "Test")
        # 关闭行尾转换：系统级 autocrlf=true（Git for Windows 默认装法）会让 worktree 检出 CRLF，
        # 与 _write 落盘的 LF 运行目录字节逐行不等——字节断言红、三方合并整文件同行冲突（每日巡检 WDA-246）
        self._git(self.repo, "config", "core.autocrlf", "false")
        # 铺一份带 src/overlay 两片与 zusage.py、turn-stats.js 的初始基线仓库
        (self.repo / "scripts").mkdir()
        shutil.copy2(ROOT / "scripts" / "build_overlay.py", self.repo / "scripts" / "build_overlay.py")
        shutil.copy2(ROOT / "scripts" / "js_strip_comments.py", self.repo / "scripts" / "js_strip_comments.py")
        (self.repo / "src" / "overlay").mkdir(parents=True)
        self.part01_base = b"// part 01 header\nvar A = 1;\nvar SHARED = 'base';\n"
        self.part02_base = b"// part 02 top\nvar B = 1;\n\n// separator\nfunction keep() { return true; }\n\nvar TAIL = 0;\n"
        _write(self.repo, "src/overlay/01-part-a.js", self.part01_base)
        _write(self.repo, "src/overlay/02-part-b.js", self.part02_base)
        _write(self.repo, "overlay.js", self.part01_base + self.part02_base)
        self.py_base = b"ALPHA = 1\n\n\ndef mid():\n    return 'base'\n\n\nOMEGA = 1\n"
        _write(self.repo, "zusage.py", self.py_base)
        _write(self.repo, "turn-stats.js", b"var TS = 1;\n")
        self._git(self.repo, "add", ".")
        self._git(self.repo, "commit", "-m", "initial baseline")
        # 运行目录预置基线字节
        _write(self.run, "overlay.js", self.part01_base + self.part02_base)
        _write(self.run, "zusage.py", self.py_base)
        _write(self.run, "turn-stats.js", b"var TS = 1;\n")

    def _git(self, cwd, *args):
        proc = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, encoding="utf-8",
                              errors="replace", timeout=30, creationflags=deploy_hot._NO_WINDOW)
        self.assertEqual(proc.returncode, 0, f"git {' '.join(args)} failed: {proc.stderr}")
        return proc.stdout.strip()

    def _add_worktree(self, name, rev="HEAD"):
        wt = self.base_dir / name
        self._git(self.repo, "worktree", "add", "-d", str(wt), rev)
        return wt

    def _deploy_from(self, wt, argv):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(deploy_hot, "ROOT", Path(wt)), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = deploy_hot.main(["--wait", "0", *argv], run_dir=self.run, check=_ok_check,
                                   evidence=lambda node, port: (False, "skip"), pids=lambda: None)
        return code, out.getvalue()

    def test_hot_files_can_be_redeployed_repeatedly_from_same_worktree(self):
        """同一目录连续多次修改普通热文件（zusage.py / overlay.js）无需先 commit，来源账放行覆盖。"""
        _write(self.repo, "turn-stats.js", b"var TS = 2;\n")
        code, out = self._deploy_from(self.repo, ["--reason", "r1", "--files", "turn-stats.js"])
        self.assertEqual(code, 0, out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 2;\n")
        _write(self.repo, "turn-stats.js", b"var TS = 3;\n")
        code, out = self._deploy_from(self.repo, ["--reason", "r2", "--files", "turn-stats.js"])
        self.assertEqual(code, 0, out)
        self.assertIn("本工作目录上次经本工具部署的字节，可覆盖", out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 3;\n")

    def test_same_directory_assembles_latest_overlay_parts_live_and_blocks_broken_parts(self):
        """同目录并行任务改了 src/overlay/*.js 尚未跑 build_overlay.py 时，部署自动实时拼接最新分片，
        不拿旧根 overlay.js 回退分片改动；若分片有杂散非法文件则阻断部署。"""
        _write(self.repo, "src/overlay/01-part-a.js", b"// part 01 header\nvar A = 99;\nvar SHARED = 'base';\n")
        # 故意不更新根 overlay.js（模拟同目录另一个任务刚改完分片尚未跑 sync_plugin.py）
        code, out = self._deploy_from(self.repo, ["--reason", "live-build", "--files", "overlay.js"])
        self.assertEqual(code, 0, out)
        self.assertIn("实时拼接最新分片", out)
        self.assertIn(b"var A = 99;", (self.run / "overlay.js").read_bytes())
        # 放入不合命名契约的杂散 .js 分片：构建器报错，deploy_hot 按 bundle-error 阻断
        _write(self.repo, "src/overlay/stray.js", b"bad\n")
        code, out = self._deploy_from(self.repo, ["--reason", "bad-part", "--files", "overlay.js"])
        self.assertEqual(code, 1, out)
        self.assertIn("分片错误 overlay.js", out)
        self.assertIn(b"var A = 99;", (self.run / "overlay.js").read_bytes(), "运行文件未被坏分片污染")

    def test_parallel_worktrees_touching_disjoint_files_do_not_clobber_or_block_each_other(self):
        """wt-A 改 overlay.js、wt-B 改 zusage.py，两边都不传 --files 裸跑全量部署：互不覆盖、互不报错。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "src/overlay/01-part-a.js", b"// part 01 header\nvar A = 42;\nvar SHARED = 'base';\n")
        code, out = self._deploy_from(wt_a, ["--reason", "task-a"])
        self.assertEqual(code, 0, out)
        self.assertIn(b"var A = 42;", (self.run / "overlay.js").read_bytes())

        _write(wt_b, "zusage.py", self.py_base.replace(b"OMEGA = 1", b"OMEGA = 77"))
        code, out = self._deploy_from(wt_b, ["--reason", "task-b"])
        self.assertEqual(code, 0, out)
        self.assertIn("已含并行工作树", out)
        self.assertIn(b"var A = 42;", (self.run / "overlay.js").read_bytes(), "wt-A 的 overlay.js 热重载保持生效")
        self.assertIn(b"OMEGA = 77", (self.run / "zusage.py").read_bytes(), "wt-B 的 zusage.py 热重载同时生效")

    def test_parallel_worktrees_editing_same_single_file_auto_merge_and_retire_when_reverted(self):
        """wt-A 与 wt-B 同时改 zusage.py 不同区域：自动三方合并叠加；A 继续迭代第 2 版仍保留 B；B 还原后自动退栈。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "zusage.py", self.py_base.replace(b"ALPHA = 1", b"ALPHA = 10"))
        code, out = self._deploy_from(wt_a, ["--reason", "task-a1", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)

        _write(wt_b, "zusage.py", self.py_base.replace(b"OMEGA = 1", b"OMEGA = 20"))
        code, out = self._deploy_from(wt_b, ["--reason", "task-b1", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)
        self.assertIn("自动三方合并叠加", out)
        merged = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 10", merged)
        self.assertIn(b"OMEGA = 20", merged)

        # wt-A 继续迭代第 2 版（ALPHA = 11）：重新合并后仍保留 wt-B 的 OMEGA = 20
        _write(wt_a, "zusage.py", self.py_base.replace(b"ALPHA = 1", b"ALPHA = 11"))
        code, out = self._deploy_from(wt_a, ["--reason", "task-a2", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)
        merged2 = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 11", merged2)
        self.assertIn(b"OMEGA = 20", merged2)

        # wt-B 还原自己的改动：wt-A 再改第 3 版部署时 wt-B 自动从 peers 退栈
        _write(wt_b, "zusage.py", self.py_base)
        _write(wt_a, "zusage.py", self.py_base.replace(b"ALPHA = 1", b"ALPHA = 12"))
        code, out = self._deploy_from(wt_a, ["--reason", "task-a3", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)
        merged3 = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 12", merged3)
        self.assertIn(b"OMEGA = 1", merged3)
        entry = deploy_hot.read_origin(self.run)[str(wt_a)]["files"]["zusage.py"]
        self.assertNotIn("peers", entry, "对端已无差异时自动退栈")

    def test_three_worktrees_editing_overlay_parts_compose_together(self):
        """三个并行 worktree 各自改 overlay 的不同分片（或同分片不同行），依次热部署后三方改动同时在线。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        wt_c = self._add_worktree("wt-c")
        _write(wt_a, "src/overlay/01-part-a.js", b"// part 01 header\nvar A = 101;\nvar SHARED = 'base';\n")
        _write(wt_b, "src/overlay/02-part-b.js", self.part02_base.replace(b"var B = 1;", b"var B = 202;"))
        _write(wt_c, "src/overlay/02-part-b.js", self.part02_base.replace(b"var TAIL = 0;", b"var TAIL = 0;\nvar C_EXTRA = 303;"))

        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "overlay.js"])[0], 0)
        self.assertEqual(self._deploy_from(wt_b, ["--reason", "b", "--files", "overlay.js"])[0], 0)
        code, out = self._deploy_from(wt_c, ["--reason", "c", "--files", "overlay.js"])
        self.assertEqual(code, 0, out)
        final_js = (self.run / "overlay.js").read_bytes()
        self.assertIn(b"var A = 101;", final_js)
        self.assertIn(b"var B = 202;", final_js)
        self.assertIn(b"var C_EXTRA = 303;", final_js)

    def test_older_worktree_behind_main_never_regresses_main_commits(self):
        """老 worktree 分叉早于最新 main 时（install-release.md §2）：
        1) 老树未改的文件（turn-stats.js）在全量部署时不回退运行目录里已演进的 main 新版；
        2) 老树改过的文件（zusage.py）与新树合并时先演进到 main 再叠加，不丢 main 已合入的中间提交。"""
        wt_old = self._add_worktree("wt-old")
        # 主仓库（main 分支）演进一版：改了 zusage.py 的 mid() 与 turn-stats.js
        evolved_py = self.py_base.replace(b"return 'base'", b"return 'main-v2'")
        _write(self.repo, "zusage.py", evolved_py)
        _write(self.repo, "turn-stats.js", b"var TS = 'main-v2';\n")
        self._git(self.repo, "add", "zusage.py", "turn-stats.js")
        self._git(self.repo, "commit", "-m", "main evolution v2")
        # 运行目录跟进到 main-v2，且新建基于 main-v2 的 wt_new 改了 OMEGA
        _write(self.run, "zusage.py", evolved_py)
        _write(self.run, "turn-stats.js", b"var TS = 'main-v2';\n")
        wt_new = self._add_worktree("wt-new")
        _write(wt_new, "zusage.py", evolved_py.replace(b"OMEGA = 1", b"OMEGA = 999"))
        self.assertEqual(self._deploy_from(wt_new, ["--reason", "new-wt"])[0], 0)

        # 老树 wt_old（仍停在旧分叉，turn-stats.js 仍是旧版 TS=1）只改了 ALPHA = 888，裸跑全量部署
        _write(wt_old, "zusage.py", self.py_base.replace(b"ALPHA = 1", b"ALPHA = 888"))
        code, out = self._deploy_from(wt_old, ["--reason", "old-wt"])
        self.assertEqual(code, 0, out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 'main-v2';\n",
                         "老树未改的落后文件绝不回退运行目录新版")
        landed_py = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 888", landed_py, "老树的净改动生效")
        self.assertIn(b"return 'main-v2'", landed_py, "main 已合入的中间提交未回退")
        self.assertIn(b"OMEGA = 999", landed_py, "新树的并行改动继续保留")

    def test_true_same_line_conflict_blocks_cleanly_without_touching_runtime(self):
        """两个 worktree 改同一文件同一行成不同内容时，报合并冲突、退出码 1、运行文件保持原样。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "zusage.py", self.py_base.replace(b"ALPHA = 1", b"ALPHA = 'from-a'"))
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "zusage.py"])[0], 0)
        expected = (self.run / "zusage.py").read_bytes()

        _write(wt_b, "zusage.py", self.py_base.replace(b"ALPHA = 1", b"ALPHA = 'from-b'"))
        code, out = self._deploy_from(wt_b, ["--reason", "b", "--files", "zusage.py"])
        self.assertEqual(code, 1, out)
        self.assertIn("合并冲突 zusage.py", out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), expected, "冲突时不写入任何冲突标记")

    def test_deleted_worktree_stays_protected_until_drop_stale_origins_is_passed(self):
        """对端 worktree 被删除后默认受保护并提示 --drop-stale-origins；传入该旗标后清理陈旧来源并允许部署。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "turn-stats.js", b"var TS = 'from-a';\n")
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "turn-stats.js"])[0], 0)
        self._git(self.repo, "worktree", "remove", "--force", str(wt_a))

        _write(wt_b, "turn-stats.js", b"var TS = 'from-b';\n")
        code, out = self._deploy_from(wt_b, ["--reason", "b", "--files", "turn-stats.js"])
        self.assertEqual(code, 1, out)
        self.assertIn("受保护  turn-stats.js", out)
        self.assertIn("--drop-stale-origins", out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 'from-a';\n")

        # 带上 --drop-stale-origins 同轮部署：认出是已删除的 wt-a 留下的入账字节，清理陈旧来源并当场接管部署；
        # 对照：外部手工热修（未入账）即使传 --drop-stale-origins 也照旧受保护。
        code, out = self._deploy_from(wt_b, ["--drop-stale-origins", "--reason", "b-takeover", "--files", "turn-stats.js"])
        self.assertEqual(code, 0, out)
        self.assertIn("来源账清理：已清 1 个", out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 'from-b';\n")
        self.assertNotIn(str(wt_a), deploy_hot.read_origin(self.run))

        _write(self.run, "turn-stats.js", b"var TS = 'hand-edited-outside-ledger';\n")
        _write(wt_b, "turn-stats.js", b"var TS = 'from-b2';\n")
        code, out = self._deploy_from(wt_b, ["--drop-stale-origins", "--reason", "b2", "--files", "turn-stats.js"])
        self.assertEqual(code, 1, out)
        self.assertIn("受保护  turn-stats.js", out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 'hand-edited-outside-ledger';\n")

    def _backups(self):
        return sorted(p.name for p in self.run.glob(".pre-*"))

    def _deploy_gated_on_lock(self, wt, argv, while_waiting):
        """在独立线程里从 wt 部署：线程带着算好的计划走到取部署锁时停住，先让 while_waiting() 跑完再放行。
        返回 (退出码, 输出)。"""
        plan_ready, go = threading.Event(), threading.Event()
        real_lock = deploy_hot.file_lock
        holder, result = {}, {}

        def gated_lock(path, *args, **kwargs):
            # 等锁的部署一走到取部署锁这里，计划已经算完：停住，给主线程留出「抢先落地」的窗口
            if (threading.current_thread() is holder.get("thread")
                    and Path(path) == deploy_hot.deploy_lock_path(self.run)):
                plan_ready.set()
                if not go.wait(10):
                    raise AssertionError("主线程没有放行")
            return real_lock(path, *args, **kwargs)

        def run():
            try:
                result["code"], result["out"] = self._deploy_from(wt, argv)
            except BaseException as exc:   # 线程里的异常不会传到主线程：存起来回主线程再抛
                result["error"] = exc

        with mock.patch.object(deploy_hot, "file_lock", gated_lock):
            thread = threading.Thread(target=run, daemon=True)
            holder["thread"] = thread
            thread.start()
            try:
                self.assertTrue(plan_ready.wait(15), "等锁的部署没有走到取部署锁这一步")
                while_waiting()
            finally:
                go.set()
                thread.join(30)
        self.assertFalse(thread.is_alive(), "等锁的部署没有结束")
        if "error" in result:
            raise result["error"]
        return result["code"], result["out"]

    def test_replans_inside_the_lock_after_a_concurrent_deploy_rewrote_the_runtime(self):
        """部署锁＋锁内重算：B 的计划算完后在部署锁上排队，期间 A 抢先落地；B 拿到锁时发现运行目录变了，
        在锁内重算并三方合并，而不是带着过期计划去写（那会在写前比对处失败，或把 A 的改动盖掉）。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "zusage.py", self.py_base.replace(b"ALPHA = 1", b"ALPHA = 10"))
        _write(wt_b, "zusage.py", self.py_base.replace(b"OMEGA = 1", b"OMEGA = 20"))

        def a_lands_first():
            code, out = self._deploy_from(wt_a, ["--reason", "a", "--files", "zusage.py"])
            self.assertEqual(code, 0, out)

        code, out = self._deploy_gated_on_lock(wt_b, ["--reason", "b", "--files", "zusage.py"], a_lands_first)
        self.assertEqual(code, 0, out)
        self.assertIn("检测到并发部署刚刚更新了运行目录，锁内自动重算合并计划", out)
        self.assertIn("自动三方合并叠加", out)
        landed = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 10", landed, "A 抢先落地的改动不能被 B 的过期计划盖掉")
        self.assertIn(b"OMEGA = 20", landed)

    def test_a_replan_that_leaves_nothing_to_deploy_still_runs_the_backup_cleanup(self):
        """锁内重算后没有要写的文件（等锁期间别的会话落地了一模一样的字节）：释放锁、照常执行同跑的
        --prune-backups，退出码 0。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        for wt in (wt_a, wt_b):
            _write(wt, "turn-stats.js", b"var TS = 'same';\n")
        pruned = []
        with mock.patch.object(deploy_hot, "run_backup_prune",
                               side_effect=lambda *args, **kwargs: pruned.append(args) or ([], [])):
            code, out = self._deploy_gated_on_lock(
                wt_b, ["--reason", "b", "--files", "turn-stats.js", "--prune-backups"],
                lambda: self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "turn-stats.js"])[0], 0))
        self.assertEqual(code, 0, out)
        self.assertIn("检测到并发部署刚刚更新了运行目录，锁内自动重算合并计划", out)
        self.assertEqual(len(pruned), 1, "重算后计划为空也要执行同跑的备份清理")

    def test_a_dead_peer_of_a_live_holder_stays_protected_until_drop_stale_origins(self):
        """合并条目记着两个来源：持有者还活着、它的对端被删。默认仍受保护（不悄悄丢掉已删对端的改动）；
        --drop-stale-origins 才释放已删对端并接管。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        wt_c = self._add_worktree("wt-c")
        _write(wt_a, "zusage.py", self.py_base.replace(b"ALPHA = 1", b"ALPHA = 10"))
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "zusage.py"])[0], 0)
        _write(wt_b, "zusage.py", self.py_base.replace(b"OMEGA = 1", b"OMEGA = 20"))
        self.assertEqual(self._deploy_from(wt_b, ["--reason", "b", "--files", "zusage.py"])[0], 0)
        self.assertEqual(deploy_hot.read_origin(self.run)[str(wt_b)]["files"]["zusage.py"]["peers"], [str(wt_a)])
        self._git(self.repo, "worktree", "remove", "--force", str(wt_a))

        _write(wt_c, "zusage.py", self.py_base.replace(b"return 'base'", b"return 'from-c'"))
        code, out = self._deploy_from(wt_c, ["--reason", "c", "--files", "zusage.py"])
        self.assertEqual(code, 1, out)
        self.assertIn("受保护  zusage.py", out)
        self.assertIn("--drop-stale-origins", out)
        self.assertIn(b"ALPHA = 10", (self.run / "zusage.py").read_bytes(), "默认不丢已删对端的改动")

        code, out = self._deploy_from(wt_c, ["--drop-stale-origins", "--reason", "c2", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)
        self.assertIn("来源账清理：已清 1 个", out)
        landed = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"return 'from-c'", landed)
        self.assertIn(b"OMEGA = 20", landed, "活着的持有者的改动保留")
        self.assertNotIn(b"ALPHA = 10", landed, "已删对端的改动随旗标释放")

    def test_the_side_that_landed_the_merge_keeps_the_peer_change_when_it_iterates(self):
        """peers 继承链：落地合并的一方（账上带 peers）再改再部署，仍把对端的改动叠回去，不退回成自己单独的字节。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "zusage.py", self.py_base.replace(b"ALPHA = 1", b"ALPHA = 10"))
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "zusage.py"])[0], 0)
        _write(wt_b, "zusage.py", self.py_base.replace(b"OMEGA = 1", b"OMEGA = 20"))
        self.assertEqual(self._deploy_from(wt_b, ["--reason", "b", "--files", "zusage.py"])[0], 0)
        _write(wt_b, "zusage.py", self.py_base.replace(b"OMEGA = 1", b"OMEGA = 21"))
        code, out = self._deploy_from(wt_b, ["--reason", "b2", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)
        landed = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 10", landed, "对端的改动不能在本方迭代时丢失")
        self.assertIn(b"OMEGA = 21", landed)
        entry = deploy_hot.read_origin(self.run)[str(wt_b)]["files"]["zusage.py"]
        self.assertEqual(entry.get("peers"), [str(wt_a)], "继承链继续记在账上")

    def test_redeploying_unchanged_bytes_over_a_matching_merge_is_not_rewritten(self):
        """合并结果与运行目录已有字节相同（单文件路径）：判「相同」、不重写运行文件、不留新备份，
        省掉一次无谓的热重载。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "zusage.py", self.py_base.replace(b"ALPHA = 1", b"ALPHA = 10"))
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "zusage.py"])[0], 0)
        _write(wt_b, "zusage.py", self.py_base.replace(b"OMEGA = 1", b"OMEGA = 20"))
        self.assertEqual(self._deploy_from(wt_b, ["--reason", "b", "--files", "zusage.py"])[0], 0)
        target = self.run / "zusage.py"
        before = (target.stat().st_mtime_ns, target.read_bytes(), self._backups())
        code, out = self._deploy_from(wt_b, ["--reason", "b-again", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)
        self.assertIn("相同    zusage.py（已含并行工作树", out)
        self.assertIn("保留不动", out)
        self.assertNotIn("待部署  zusage.py", out)
        self.assertEqual((target.stat().st_mtime_ns, target.read_bytes(), self._backups()), before,
                         "字节没变就不重写运行文件、不留新备份")

    def test_same_line_edits_in_the_same_overlay_part_report_a_conflict(self):
        """分片路径的真冲突：两个 worktree 改同一分片的同一行，报「合并冲突」、退出码 1、运行文件原样。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "src/overlay/02-part-b.js", self.part02_base.replace(b"var B = 1;", b"var B = 101;"))
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "overlay.js"])[0], 0)
        expected = (self.run / "overlay.js").read_bytes()
        _write(wt_b, "src/overlay/02-part-b.js", self.part02_base.replace(b"var B = 1;", b"var B = 202;"))
        code, out = self._deploy_from(wt_b, ["--reason", "b", "--files", "overlay.js"])
        self.assertEqual(code, 1, out)
        self.assertIn("合并冲突 overlay.js", out)
        self.assertIn("src/overlay/02-part-b.js", out)
        self.assertEqual((self.run / "overlay.js").read_bytes(), expected, "冲突时运行文件原样，不写冲突标记")

    def test_an_old_worktree_slice_edit_is_evolved_onto_main_before_stacking(self):
        """分片路径的老分叉演进：main 改了 01 分片，新树在 main 上又叠了 02 的改动；老树（分叉早于 main）只改了 02 的另一处。
        老树部署时先把自己的分片改动叠到 main 的分片上，再叠新树的，三方改动同时在线。"""
        wt_old = self._add_worktree("wt-old")
        part01_v2 = b"// part 01 header\nvar A = 'main-v2';\nvar SHARED = 'base';\n"
        _write(self.repo, "src/overlay/01-part-a.js", part01_v2)
        _write(self.repo, "overlay.js", part01_v2 + self.part02_base)
        self._git(self.repo, "add", ".")
        self._git(self.repo, "commit", "-m", "main evolves slice 01")
        _write(self.run, "overlay.js", part01_v2 + self.part02_base)
        wt_new = self._add_worktree("wt-new")
        _write(wt_new, "src/overlay/02-part-b.js", self.part02_base + b"var C_EXTRA = 9;\n")
        self.assertEqual(self._deploy_from(wt_new, ["--reason", "new", "--files", "overlay.js"])[0], 0)

        _write(wt_old, "src/overlay/02-part-b.js", self.part02_base.replace(b"var B = 1;", b"var B = 888;"))
        code, out = self._deploy_from(wt_old, ["--reason", "old", "--files", "overlay.js"])
        self.assertEqual(code, 0, out)
        final = (self.run / "overlay.js").read_bytes()
        self.assertIn(b"var A = 'main-v2';", final, "main 的分片改动不回退")
        self.assertIn(b"var B = 888;", final, "老树的分片改动生效")
        self.assertIn(b"var C_EXTRA = 9;", final, "新树的并行改动保留")

    def test_an_explicitly_named_file_is_deployed_even_when_untouched_and_behind_main(self):
        """规格声明的取舍：「落后 main 且未改就跳过」只作用于全量扫描；显式 --files 点名等于明确要本树版本。"""
        wt_old = self._add_worktree("wt-old")
        evolved = b"var TS = 'main-v2';\n"
        _write(self.repo, "turn-stats.js", evolved)
        self._git(self.repo, "add", ".")
        self._git(self.repo, "commit", "-m", "main evolves turn-stats")
        _write(self.run, "turn-stats.js", evolved)
        code, out = self._deploy_from(wt_old, ["--reason", "old-explicit", "--files", "turn-stats.js"])
        self.assertEqual(code, 0, out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 1;\n")

    def test_drop_stale_origins_standalone_dry_run_and_busy_deploy_lock(self):
        """--drop-stale-origins 单独使用：--dry-run 只预告不写账；真清理不部署任何文件并提示接管办法；
        部署锁被占时按受阻退出、账本不动。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "turn-stats.js", b"var TS = 'from-a';\n")
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "turn-stats.js"])[0], 0)
        self._git(self.repo, "worktree", "remove", "--force", str(wt_a))
        ledger = self.run / ".main-gen" / "deploy-origin.json"
        before = ledger.read_bytes()

        code, out = self._deploy_from(wt_b, ["--drop-stale-origins", "--dry-run"])
        self.assertEqual(code, 0, out)
        self.assertIn("来源账清理：将清 1 个", out)
        self.assertEqual(ledger.read_bytes(), before, "dry-run 不写账")

        real_lock = deploy_hot.file_lock

        def busy_deploy_lock(path, *args, **kwargs):
            if Path(path) == deploy_hot.deploy_lock_path(self.run):
                raise deploy_hot.FileLockBusy("deploy lock is busy")
            return real_lock(path, *args, **kwargs)

        with mock.patch.object(deploy_hot, "file_lock", busy_deploy_lock):
            code, out = self._deploy_from(wt_b, ["--drop-stale-origins"])
        self.assertEqual(code, 1, out)
        self.assertIn("另一个部署正占着部署锁", out)
        self.assertEqual(ledger.read_bytes(), before, "拿不到部署锁就不改账本")

        # 与部署同跑时同样：清理没做成就说清楚并停下，不带着没清的账继续往下部署。
        # 锁只忙这一次（清理拿锁时被占、随后部署取锁时已经空了）：回退成「忽略清理失败继续走」就会真的部署下去
        _write(wt_b, "turn-stats.js", b"var TS = 'from-b';\n")
        tripped = []

        def busy_once_deploy_lock(path, *args, **kwargs):
            if Path(path) == deploy_hot.deploy_lock_path(self.run) and not tripped:
                tripped.append(path)
                raise deploy_hot.FileLockBusy("deploy lock is busy")
            return real_lock(path, *args, **kwargs)

        with mock.patch.object(deploy_hot, "file_lock", busy_once_deploy_lock):
            code, out = self._deploy_from(wt_b, ["--drop-stale-origins", "--reason", "b", "--files", "turn-stats.js"])
        self.assertEqual((code, len(tripped)), (1, 1), out)
        self.assertIn("来源账没有清理", out)
        self.assertEqual(ledger.read_bytes(), before, "拿不到部署锁就不改账本")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 'from-a';\n", "没有部署任何文件")

        code, out = self._deploy_from(wt_b, ["--drop-stale-origins"])
        self.assertEqual(code, 0, out)
        self.assertIn("来源账清理：已清 1 个", out)
        self.assertIn("要接管它们", out)
        self.assertNotIn(str(wt_a), deploy_hot.read_origin(self.run))
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 'from-a';\n", "单独清理不部署任何文件")

    def test_files_without_reason_is_rejected_even_with_cleanup_flags(self):
        """--files 点名部署必须带 --reason：清理旗标只在不部署时才能代替它，否则备份名会变成 .pre-None-…。"""
        _write(self.repo, "turn-stats.js", b"var TS = 2;\n")
        for argv in (["--files", "turn-stats.js", "--prune-backups"], ["--files", "turn-stats.js", "--drop-stale-origins"]):
            with self.subTest(argv=argv):
                with self.assertRaises(SystemExit) as caught:
                    self._deploy_from(self.repo, argv)
                self.assertEqual(caught.exception.code, 2)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 1;\n", "参数被拒，什么都没部署")
        self.assertEqual(self._backups(), [])

    def test_a_conflict_in_a_domain_group_blocks_the_whole_group(self):
        """整组规则把「合并冲突」算作闭包阻断：组里一个文件冲突，同组本来可部署的兄弟文件也带上 closure、整组不部署。"""
        duo_a, duo_b = "domain-turn-text.cjs", "domain-release-notes.cjs"
        duo_base = b"// domain duo\nvar ROW = 1;\n"
        for name in (duo_a, duo_b):
            _write(self.repo, name, duo_base)
            _write(self.run, name, duo_base)
        self._git(self.repo, "add", ".")
        self._git(self.repo, "commit", "-m", "add domain duo")
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        landed = duo_base.replace(b"ROW = 1;", b"ROW = 'from-a';")
        _write(wt_a, duo_b, landed)       # wt-a 改过这个文件，并经本工具部署进了运行目录
        _write(self.run, duo_b, landed)
        deploy_hot.record_origin(self.run, wt_a, {duo_b: deploy_hot.origin_sha256(landed)})
        _write(wt_b, duo_b, duo_base.replace(b"ROW = 1;", b"ROW = 'from-b';"))   # 同一行改成不同内容：真冲突
        _write(wt_b, duo_a, duo_base.replace(b"ROW = 1;", b"ROW = 2;"))          # 兄弟文件本来可以部署
        steps = {step["name"]: step for step in deploy_hot.make_plan(
            [duo_a, duo_b], wt_b, self.run, lambda name: deploy_hot.git_baselines(name, repo=wt_b),
            {"duo": [duo_a, duo_b]}, deploy_hot.read_origin(self.run), real_git=True)}
        self.assertEqual(steps[duo_b]["action"], "conflict")
        self.assertEqual(steps[duo_a]["action"], "deploy")
        self.assertEqual(steps[duo_a]["closure"], [duo_b], "冲突的兄弟文件让整组不部署")
        self.assertIn("整组不部署", deploy_hot.describe(steps[duo_a]))

    def test_product_deploy_verifies_candidate_and_fails_closed(self):
        # §7.3：验证对象是「即将部署的最终字节」——正常部署记录通过；验证器拒绝时
        # 候选不写运行目录、原产物保留、退出码非 0。
        _write(self.repo, "src/overlay/01-part-a.js", b"// part 01 header\nvar A = 101;\nvar SHARED = 'base';\n")
        code, out = self._deploy_from(self.repo, ["--reason", "a", "--files", "overlay.js"])
        self.assertEqual(code, 0, out)
        states = [value[0] for key, value in deploy_hot._verified_candidates.items() if key[0] == "overlay.js"]
        self.assertTrue(states and states[-1] == deploy_hot.VERIFIED_TRANSFORM,
                        "正常部署应记录完整转换验证通过（2.2 状态模型）")

        expected = (self.run / "overlay.js").read_bytes()
        _write(self.repo, "src/overlay/01-part-a.js", b"// part 01 header\nvar A = 202;\nvar SHARED = 'base';\n")

        class _BadVerifier:
            @staticmethod
            def verify_artifact(*_a, **_k):
                raise RuntimeError("stub reject")

        with mock.patch.object(deploy_hot, "_transform_verifier", return_value=_BadVerifier):
            code, out = self._deploy_from(self.repo, ["--reason", "b", "--files", "overlay.js"])
        self.assertNotEqual(code, 0, out)
        self.assertIn("转换验证未通过", out)
        self.assertEqual((self.run / "overlay.js").read_bytes(), expected, "验证失败不写运行目录")

    def test_non_bundle_hot_file_skips_candidate_verification(self):
        before = len(deploy_hot._verified_candidates)
        _write(self.repo, "turn-stats.js", b"var TS = 9;\n")
        code, out = self._deploy_from(self.repo, ["--reason", "t", "--files", "turn-stats.js"])
        self.assertEqual(code, 0, out)
        self.assertEqual(len(deploy_hot._verified_candidates), before, "非拼接产物不做候选验证")

    def test_reading_a_peer_bundle_never_runs_the_peer_build_script(self):
        """读对端工作树的拼接产物时构建脚本固定用本树的：来源账里的对端路径可被手改，不执行那边的代码。"""
        wt = self._add_worktree("wt-poison")
        marker = self.base_dir / "poison-ran"
        _write(wt, "scripts/build_overlay.py",
               ("from pathlib import Path\nPath({!r}).write_text('ran')\n\n\ndef assemble_bytes(src_dir):\n"
                "    return b'poisoned', {{}}\n").format(str(marker)).encode())
        data, _rebuilt, err = deploy_hot.read_work_bytes(wt, "overlay.js", builder_root=self.repo)
        self.assertIsNone(err)
        self.assertIn(b"var A = 1;", data, "用本树的构建脚本拼对端的分片")
        self.assertFalse(marker.exists(), "对端工作树里的构建脚本没有被执行")
        data, _rebuilt, _err = deploy_hot.read_work_bytes(wt, "overlay.js")
        self.assertEqual(data, b"poisoned")
        self.assertTrue(marker.exists(), "对照组：不钉构建器时执行的是工作树自己的构建脚本")
        marker.unlink()

    def test_product_level_merge_without_original_blocks_instead_of_syntax_gate(self):
        """§10（2.2 收紧，翻转 2.1 口径）：本树没有分片目录、只剩根产物改动时，与对端分片改动
        只能做产物级合并——拿不出未转换原文就阻断部署（parse-only 不再冒充转换验证），
        运行文件保持原样；对端构建脚本被换成毒药也不该被执行。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "src/overlay/01-part-a.js", b"// part 01 header\nvar A = 101;\nvar SHARED = 'base';\n")
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "overlay.js"])[0], 0)
        expected = (self.run / "overlay.js").read_bytes()
        _write(wt_a, "scripts/build_overlay.py", b"def assemble_bytes(src_dir):\n    return b'poisoned', {}\n")
        deploy_hot._BUILDER_CACHE.clear()   # wt-a 部署时已缓存过它真正的构建脚本：清掉，毒药才会被加载
        shutil.rmtree(wt_b / "src" / "overlay")
        _write(wt_b, "overlay.js", self.part01_base + self.part02_base.replace(b"var TAIL = 0;", b"var TAIL = 7;"))
        code, out = self._deploy_from(wt_b, ["--reason", "b", "--files", "overlay.js"])
        self.assertEqual(code, 1, out)
        self.assertIn("分片错误 overlay.js", out)
        self.assertIn("parse-only", out, "阻断原因要点明「parse-only 不作为转换验证通过」")
        self.assertNotIn("poisoned", out, "对端构建脚本没有被执行")
        self.assertEqual((self.run / "overlay.js").read_bytes(), expected, "运行文件保持原样")

    def test_origin_holder_breaks_a_timestamp_tie_towards_the_last_ledger_row(self):
        """origin_holder 平局规则：两个工作树记着同一份字节且时间戳相同，取账里靠后的那一条（字典遍历顺序即插入顺序）。"""
        data = b"console.log('tie');\n"
        digest = deploy_hot.origin_sha256(data)
        entry = {"sha256": digest, "at": 5}
        origin = {str(self.base_dir / "w1"): {"at": 5, "files": {"turn-stats.js": dict(entry)}},
                  str(self.base_dir / "w2"): {"at": 5, "files": {"turn-stats.js": dict(entry)}}}
        holder, row = deploy_hot.origin_holder(origin, "turn-stats.js", data)
        self.assertEqual(holder, str(self.base_dir / "w2"))
        self.assertEqual(row, entry)

    def test_a_build_script_that_raises_is_reported_as_a_bundle_error(self):
        """构建脚本抛任意异常都按「分片错误」阻断部署，不让 traceback 冒出来；运行文件不动。"""
        _write(self.repo, "scripts/build_overlay.py", b"raise RuntimeError('builder exploded')\n")
        _write(self.repo, "src/overlay/01-part-a.js", b"// part 01 header\nvar A = 5;\nvar SHARED = 'base';\n")
        code, out = self._deploy_from(self.repo, ["--reason", "boom", "--files", "overlay.js"])
        self.assertEqual(code, 1, out)
        self.assertIn("分片错误 overlay.js", out)
        self.assertIn("builder exploded", out)
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.part01_base + self.part02_base)

    def test_a_peer_product_that_cannot_be_built_is_a_bundle_error_not_a_merge_conflict(self):
        """本树没有分片目录、构建脚本又坏了：读对端的拼接产物失败时报「分片错误」并点明原因，
        不冒充「合并冲突」；运行文件不动。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "src/overlay/01-part-a.js", b"// part 01 header\nvar A = 101;\nvar SHARED = 'base';\n")
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "overlay.js"])[0], 0)
        expected = (self.run / "overlay.js").read_bytes()
        shutil.rmtree(wt_b / "src" / "overlay")
        _write(wt_b, "scripts/build_overlay.py", b"raise RuntimeError('local builder too old')\n")
        _write(wt_b, "overlay.js", self.part01_base + self.part02_base.replace(b"var TAIL = 0;", b"var TAIL = 7;"))
        code, out = self._deploy_from(wt_b, ["--reason", "b", "--files", "overlay.js"])
        self.assertEqual(code, 1, out)
        self.assertIn("分片错误 overlay.js", out)
        self.assertIn("local builder too old", out)
        self.assertNotIn("合并冲突", out)
        self.assertEqual((self.run / "overlay.js").read_bytes(), expected)

    def test_the_sync_lock_is_taken_once_per_process(self):
        """plugin-runtime.lock 整包可信同步也在用：flock 按打开的文件描述计数，同一个进程重复取会自己撞自己。
        已持有就不再取；没持有才取；取不到把 FileLockBusy 交给调用方。"""
        calls = []

        def fake_lock(path, *args, **kwargs):
            calls.append(Path(path).name)
            return contextlib.nullcontext()

        with mock.patch.object(deploy_hot, "file_lock", fake_lock):
            with contextlib.ExitStack() as stack:
                held = deploy_hot.take_sync_lock(stack, self.run, False)
                held = deploy_hot.take_sync_lock(stack, self.run, held)
                self.assertTrue(held)
            self.assertEqual(calls, ["plugin-runtime.lock"])
            with contextlib.ExitStack() as stack:
                self.assertTrue(deploy_hot.take_sync_lock(stack, self.run, True))
            self.assertEqual(calls, ["plugin-runtime.lock"], "已持有时不再取")
        with mock.patch.object(deploy_hot, "file_lock", side_effect=deploy_hot.FileLockBusy("busy")):
            with contextlib.ExitStack() as stack:
                with self.assertRaises(deploy_hot.FileLockBusy):
                    deploy_hot.take_sync_lock(stack, self.run, False)

    def test_a_missing_slice_in_the_local_tree_blocks_instead_of_falling_back_to_the_stale_root_product(self):
        """本树自己的分片拼不出来（构建脚本报缺文件）：按「分片错误」阻断，不静默退回过期的根产物——
        那正是这个功能要防的「过期根产物回退新分片」。"""
        _write(self.repo, "src/overlay/01-part-a.js", b"// part 01 header\nvar A = 99;\nvar SHARED = 'base';\n")
        _write(self.repo, "scripts/build_overlay.py", b"raise FileNotFoundError('slice missing')\n")
        code, out = self._deploy_from(self.repo, ["--reason", "boom", "--files", "overlay.js"])
        self.assertEqual(code, 1, out)
        self.assertIn("分片错误 overlay.js", out)
        self.assertIn("slice missing", out)
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.part01_base + self.part02_base, "运行文件不动")

    def test_peer_committed_root_product_merge_without_original_blocks(self):
        """§9.1/§10（2.2 收紧，翻转 2.1 口径）：对端只提交了根产物（本树构建器拼不出它的分片）时，
        产物级合并拿不到未转换原文——「已提交」不构成可信来源证明（§9.1），按 2.2 阻断部署
        而不是用语法门放行；运行文件保持原样。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        part01_a = b"// part 01 header\nvar A = 101;\nvar SHARED = 'base';\n"
        _write(wt_a, "src/overlay/01-part-a.js", part01_a)
        _write(wt_a, "overlay.js", part01_a + self.part02_base)   # 对端已提交的根产物与它的分片一致
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "overlay.js"])[0], 0)
        expected = (self.run / "overlay.js").read_bytes()
        shutil.rmtree(wt_b / "src" / "overlay")
        _write(wt_b, "scripts/build_overlay.py",
               b"raise FileNotFoundError('local builder needs a newer slice')\n")
        _write(wt_b, "overlay.js", self.part01_base + self.part02_base.replace(b"var TAIL = 0;", b"var TAIL = 7;"))
        code, out = self._deploy_from(wt_b, ["--reason", "b", "--files", "overlay.js"])
        self.assertEqual(code, 1, out)
        self.assertIn("分片错误 overlay.js", out)
        self.assertIn("parse-only", out)
        self.assertEqual((self.run / "overlay.js").read_bytes(), expected, "运行文件保持原样")

    def test_union_merge_derives_original_from_the_live_merge_snapshot(self):
        """R01（2.2 §7.2）：分片三方合并的原文与候选必须出自同一份合并快照，且在临时目录
        存续期内派生——2.1 在目录销毁后读取、异常吞掉后永远退化成语法门。这里直接驱动
        plan_union_merge 钉住：union 必须携带 bytes 原文、含双方分片改动、并能过真 acorn 验证。"""
        wt_a = self._add_worktree("wt-a")
        wt_b = self._add_worktree("wt-b")
        _write(wt_a, "src/overlay/01-part-a.js", b"// part 01 header\nvar A = 41;\nvar SHARED = 'base';\n")
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "overlay.js"])[0], 0)
        _write(wt_b, "src/overlay/02-part-b.js", self.part02_base.replace(b"var TAIL = 0;", b"var TAIL = 42;"))
        work_bytes, _rebuilt, err = deploy_hot.read_work_bytes(wt_b, "overlay.js")
        self.assertIsNone(err)
        row = deploy_hot.plan_union_merge("overlay.js", wt_b, work_bytes,
                                          (self.run / "overlay.js").read_bytes(),
                                          deploy_hot.read_origin(self.run))
        self.assertEqual(row["status"], "union")
        original = row["verify_original"]
        self.assertIsInstance(original, bytes, "R01：合并原文必须在临时目录存续期内派生成功，而不是 None")
        self.assertIn(b"var A = 41;", original, "原文含对端工作树的分片改动（来自合并快照）")
        self.assertIn(b"var TAIL = 42;", original, "原文含本树的分片改动")
        deploy_hot._transform_verifier().verify_artifact("overlay.js", original, row["bytes"])
        code, out = self._deploy_from(wt_b, ["--reason", "b", "--files", "overlay.js"])
        self.assertEqual(code, 0, out)
        final = (self.run / "overlay.js").read_bytes()
        self.assertIn(b"var A = 41;", final)
        self.assertIn(b"var TAIL = 42;", final)

    def test_union_merge_derive_failure_is_a_bundle_error_not_a_syntax_gate(self):
        """§7.4（2.2 收紧）：合并快照里派生不出原文时按 bundle-error 阻断，不再退化成语法门；
        运行文件保持原样。"""
        wt_a = self._add_worktree("wt-a")
        self.assertEqual(self._deploy_from(wt_a, ["--reason", "a", "--files", "overlay.js"])[0], 0)
        expected = (self.run / "overlay.js").read_bytes()
        wt_b = self._add_worktree("wt-b")
        _write(wt_b, "src/overlay/01-part-a.js", b"// part 01 header\nvar A = 51;\nvar SHARED = 'base';\n")
        work_bytes, _rebuilt, err = deploy_hot.read_work_bytes(wt_b, "overlay.js")
        self.assertIsNone(err)
        with mock.patch.object(deploy_hot, "_derive_original", return_value="boom：派生失败"):
            row = deploy_hot.plan_union_merge("overlay.js", wt_b, work_bytes,
                                              (self.run / "overlay.js").read_bytes(),
                                              deploy_hot.read_origin(self.run))
        self.assertEqual(row["status"], "bundle-error")
        self.assertIn("派生失败", row["error"])
        self.assertEqual((self.run / "overlay.js").read_bytes(), expected, "运行文件未动")


class DeployHotVerifyStateTests(unittest.TestCase):
    """2026-12-16 2.2 §9-§12：验证状态模型、缓存键绑定与写盘门（单元级；部署全链在
    DeployHotParallelUnionTests 的真分片夹具里覆盖）。§11.3 测试 E（锁等待/重规划后证明仍有效）
    由完整部署链覆盖：锁内重算走同一 _verify_bundle_candidate——同输入命中缓存、异输入重新验证，
    写盘门再按 sha 核对候选身份，计划后换候选必然拦下。"""

    ORIGINAL = b"var q = 1; // note\n"
    CANDIDATE = b"var q = 1; \n"   # 行注释删除后前导空格保留（重构契约的字节口径）

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.work = Path(self._tmp.name) / "work"
        self.work.mkdir()
        deploy_hot._verified_candidates.clear()
        deploy_hot._verified_ready.clear()
        deploy_hot._derived_originals.clear()
        self.addCleanup(deploy_hot._verified_candidates.clear)
        self.addCleanup(deploy_hot._verified_ready.clear)
        self.addCleanup(deploy_hot._derived_originals.clear)

    def _verify(self, data=None, original=deploy_hot._UNSET, name="overlay.js"):
        return deploy_hot._verify_bundle_candidate(name, self.CANDIDATE if data is None else data,
                                                   self.work, verify_original=original)

    def test_regular_deploy_without_derivable_source_blocks(self):
        # §9.2（2.2 收紧）：_UNSET 路径派生失败（无分片/无构建器）= BLOCKED，不再静默放行已提交产物
        with mock.patch.object(deploy_hot, "ROOT", self.work):
            state, detail = self._verify()
        self.assertEqual(state, deploy_hot.BLOCKED)
        self.assertIn("原文派生失败", detail)

    def test_broken_verifier_module_fails_closed(self):
        # A2 缺口：验证器材模块本身加载失败 → BLOCKED（fail-closed），异常不冒穿规划
        with mock.patch.object(deploy_hot, "_transform_verifier",
                               side_effect=ImportError("verify_js_transform.py 损坏")):
            state, detail = self._verify(original=self.ORIGINAL)
        self.assertEqual(state, deploy_hot.BLOCKED)
        self.assertIn("转换验证未通过", detail)

    def test_equipment_byte_change_forces_reverification(self):
        # 2.3-F01：fp 每次验证现算——同候选在器材字节变化后必须重验，旧 VERIFIED 不得复用
        verifier = deploy_hot._transform_verifier()
        calls = []
        real = verifier.verify_artifact

        def counting(*a, **k):
            calls.append(a[1:3])
            return real(*a, **k)

        state1, d1 = self._verify(original=self.ORIGINAL)   # 旧 fp 下先取得一份证明
        self.assertEqual(state1, deploy_hot.VERIFIED_TRANSFORM, d1)
        stripper = Path(deploy_hot.__file__).parent / "js_strip_comments.py"
        original = stripper.read_bytes()
        stripper.write_bytes(original + b"\n# fp probe (restored by addCleanup)\n")
        self.addCleanup(stripper.write_bytes, original)
        verifier = deploy_hot._transform_verifier()   # fp 已变：此处触发模块重载（2.3-F01d）
        real = verifier.verify_artifact

        def counting2(*a, **k):
            calls.append(a[1:3])
            return real(*a, **k)

        verifier.verify_artifact = counting2
        self.addCleanup(setattr, verifier, "verify_artifact", real)
        state2, d2 = self._verify(original=self.ORIGINAL)
        self.assertEqual(state2, deploy_hot.VERIFIED_TRANSFORM, d2)
        self.assertEqual(len(calls), 1, "器材字节变化后同候选必须重新执行完整验证（2.3-F01），不得复用旧证明")

    def test_transient_judge_failure_is_not_cached(self):
        # 2.3-F01e：裁判瞬时故障（crash/超时）→ BLOCKED 但不入账；故障排除后同候选转绿。
        # 确定性语义失败（如候选损坏）仍入账去重（对照 test_hand_corrupted_candidate_is_blocked）。
        verifier = deploy_hot._transform_verifier()
        real = verifier.verify_artifact

        def flaky(*a, **k):
            if not flaky.done:
                flaky.done = True
                error = verifier.VerificationError("独立裁判异常退出: crash（瞬时）")
                error.transient = True
                raise error
            return real(*a, **k)

        flaky.done = False
        verifier.verify_artifact = flaky
        self.addCleanup(setattr, verifier, "verify_artifact", real)
        state1, _ = self._verify(original=self.ORIGINAL)
        self.assertEqual(state1, deploy_hot.BLOCKED)
        state2, d2 = self._verify(original=self.ORIGINAL)
        self.assertEqual(state2, deploy_hot.VERIFIED_TRANSFORM,
                         "瞬时失败不入账，重试必须真正重验（2.3-F01e）")

    def test_derivation_cache_keys_snapshot_digest(self):
        # 2.3-F02：派生缓存键含分片快照摘要——同候选、分片文件注释变化后必须按新快照重派生，
        # 缓存里的原文必须可追溯到当前快照（不得拿旧分片快照的原文续用）
        builder_src = (
            "CALLS = {'n': 0}\n"
            "def assemble_bytes(src_dir, strip_comments=True):\n"
            "    CALLS['n'] += 1\n"
            "    raw = sorted(p.read_bytes() for p in src_dir.rglob('*.js'))[0]\n"
            "    marker = raw.split(b'\\n')[0]\n"
            "    if strip_comments:\n"
            "        return b'var q = 1; \\n', {}\n"
            "    return b'var q = 1; ' + marker + b'\\n', {}\n"
        )
        (self.work / "scripts").mkdir()
        (self.work / "scripts" / "counting_builder.py").write_text(builder_src)
        shard = self.work / "src" / "counting" / "01-a.js"
        shard.parent.mkdir(parents=True)
        shard.write_bytes(b"// v1\nvar keep = 1;\n")
        with mock.patch.dict(deploy_hot._BUNDLE_SPECS,
                             {"counting.cjs": ("scripts/counting_builder.py", "src/counting", "src_dir")}), \
                mock.patch.object(deploy_hot, "_VERIFY_PRODUCTS",
                                  deploy_hot._VERIFY_PRODUCTS | {"counting.cjs"}):
            state1, d1 = self._verify(name="counting.cjs", data=b"var q = 1; \n")
            module = deploy_hot._BUILDER_CACHE[str((self.work / "scripts" / "counting_builder.py").resolve())]
            calls_after_first = module.CALLS["n"]
            shard.write_bytes(b"// v2 changed comment\nvar keep = 1;\n")   # 候选不变、快照变
            state2, d2 = self._verify(name="counting.cjs", data=b"var q = 1; \n")
            cached = [value for key, value in deploy_hot._derived_originals.items()
                      if key[0] == "counting.cjs" and not isinstance(value, str)]
        self.assertEqual((state1, state2), (deploy_hot.VERIFIED_TRANSFORM,) * 2, (d1, d2))
        self.assertGreater(module.CALLS["n"], calls_after_first,
                           "分片快照变化后必须重派生（2.3-F02），不得命中旧快照原文")
        self.assertTrue(any(b"// v2" in item for item in cached),
                        "缓存原文必须来自当前分片快照")

    def test_derive_original_respects_root_mode_builders(self):
        # §7.3：root 型构建参数（market-engine 等）派生原文时必须传快照树根本身，不得统一传 src_dir
        builder_src = (
            "def assemble_bytes(root, strip_comments=True):\n"
            "    assert (root / 'src' / 'fake').is_dir(), f'not a tree root: {root}'\n"
            "    return b'var root_mode = 1;\\n', {}\n"
        )
        (self.work / "scripts").mkdir()
        (self.work / "scripts" / "fake_builder.py").write_text(builder_src)
        (self.work / "src" / "fake").mkdir(parents=True)
        with mock.patch.dict(deploy_hot._BUNDLE_SPECS,
                             {"fake-root.cjs": ("scripts/fake_builder.py", "src/fake", "root")}):
            original = deploy_hot._derive_original("fake-root.cjs", self.work, self.work)
        self.assertEqual(original, b"var root_mode = 1;\n")

    def test_product_level_merge_without_original_blocks(self):
        # §10（2.2 收紧）：产物级合并拿不出原文 → BLOCKED，parse-only 不再作为转换验证通过
        state, detail = self._verify(original=None)
        self.assertEqual(state, deploy_hot.BLOCKED)
        self.assertIn("parse-only", detail)

    def test_given_original_verifies_and_marks_install_ready(self):
        state, detail = self._verify(original=self.ORIGINAL)
        self.assertEqual(state, deploy_hot.VERIFIED_TRANSFORM, detail)
        self.assertEqual(deploy_hot._install_gate("overlay.js", self.CANDIDATE), "")

    def test_hand_corrupted_candidate_is_blocked(self):
        # 语法合法、语义被改的反例（字符串内容被吃）：完整转换验证必须咬死
        original = b'var q = "keep/*x*/"; // c\n'
        data = b'var q = "keep";\n'
        state, detail = self._verify(data=data, original=original)
        self.assertEqual(state, deploy_hot.BLOCKED)
        self.assertIn("转换验证未通过", detail)

    def test_blocked_product_level_record_never_shadows_transform_level(self):
        # §11.2/§11.3 A：None（产物级）结果不得与完整转换验证共用命名空间——
        # 同候选随后给出原文时必须真正验证并通过，而不是复用 BLOCKED
        state1, _ = self._verify(original=None)
        self.assertEqual(state1, deploy_hot.BLOCKED)
        state2, detail2 = self._verify(original=self.ORIGINAL)
        self.assertEqual(state2, deploy_hot.VERIFIED_TRANSFORM, detail2)

    def test_same_candidate_with_two_originals_is_verified_separately(self):
        # §11.3 B：同候选字节、两份不同原文 → 分别验证，各自结论
        state_ok, _ = self._verify(original=b"var q = 1; // a\n")
        self.assertEqual(state_ok, deploy_hot.VERIFIED_TRANSFORM)
        state_bad, detail_bad = self._verify(original=b"var q = 2; // b\n")
        self.assertEqual(state_bad, deploy_hot.BLOCKED)
        self.assertIn("转换验证未通过", detail_bad)
        state_ok2, _ = self._verify(original=b"var q = 1; // c\n")
        self.assertEqual(state_ok2, deploy_hot.VERIFIED_TRANSFORM)

    def test_cache_repeats_are_deduped_within_same_equipment(self):
        # §11.3 F：同原文×同候选×同器材第二次命中缓存（2.3-F01 后指纹每次现算，
        # 「器材变化→重验」由 test_equipment_byte_change_forces_reverification 用真磁盘变异钉住）
        verifier = deploy_hot._transform_verifier()
        calls = []
        real = verifier.verify_artifact

        def counting(*a, **k):
            calls.append(a[1:3])
            return real(*a, **k)

        verifier.verify_artifact = counting
        self.addCleanup(setattr, verifier, "verify_artifact", real)
        state1, _ = self._verify(original=self.ORIGINAL)
        self.assertEqual(state1, deploy_hot.VERIFIED_TRANSFORM)
        state2, _ = self._verify(original=self.ORIGINAL)
        self.assertEqual(state2, deploy_hot.VERIFIED_TRANSFORM)
        self.assertEqual(len(calls), 1, "重复验证去重（§11.3 F）")
        self.assertEqual(deploy_hot._install_gate("overlay.js", self.CANDIDATE), "")

    def test_install_gate_refuses_bytes_that_were_never_verified(self):
        # §11.3 C＋§12：验证通过后换掉候选字节 → 旧证明对新 sha 无效；非六产物不设门
        state, _ = self._verify(original=self.ORIGINAL)
        self.assertEqual(state, deploy_hot.VERIFIED_TRANSFORM)
        tampered = self.CANDIDATE + b"var extra = 0;\n"
        self.assertIn("写盘阻断", deploy_hot._install_gate("overlay.js", tampered))
        self.assertEqual(deploy_hot._install_gate("turn-stats.js", tampered), "")

    def test_derivation_is_cached_per_candidate(self):
        # R09（A3 热点）：_UNSET 路径原文派生按候选 sha 去重——重复验证不再重复现建原文
        builder_src = (
            "CALLS = {'n': 0}\n"
            "def assemble_bytes(src_dir, strip_comments=True):\n"
            "    CALLS['n'] += 1\n"
            "    if strip_comments:\n"
            "        return b'var q = 1; \\n', {}\n"
            "    return b'var q = 1; // note\\n', {}\n"
        )
        (self.work / "scripts").mkdir()
        (self.work / "scripts" / "counting_builder.py").write_text(builder_src)
        (self.work / "src" / "counting").mkdir(parents=True)
        with mock.patch.dict(deploy_hot._BUNDLE_SPECS,
                             {"counting.cjs": ("scripts/counting_builder.py", "src/counting", "src_dir")}), \
                mock.patch.object(deploy_hot, "_VERIFY_PRODUCTS",
                                  deploy_hot._VERIFY_PRODUCTS | {"counting.cjs"}):
            state1, d1 = self._verify(name="counting.cjs", data=b"var q = 1; \n")
            state2, d2 = self._verify(name="counting.cjs", data=b"var q = 1; \n")
        self.assertEqual((state1, state2), (deploy_hot.VERIFIED_TRANSFORM,) * 2, (d1, d2))
        module = deploy_hot._BUILDER_CACHE[str((self.work / "scripts" / "counting_builder.py").resolve())]
        self.assertEqual(module.CALLS["n"], 1, "第二次命中派生缓存，不再现建原文")

    def test_git_baselines_memoizes_repo_level_constants(self):
        # R09（A8 热点3）：仓库级 rev-parse/merge-base 按 (repo, HEAD) 记忆化——逐文件循环里
        # 第二次起不再重复；HEAD 变化换键，不会拿到陈旧基线
        real_run = deploy_hot.subprocess.run
        calls = []

        def counting(cmd, *a, **k):
            calls.append(tuple(cmd[:3]))
            return real_run(cmd, *a, **k)

        self.addCleanup(deploy_hot._git_repo_consts.clear)
        with mock.patch.object(deploy_hot.subprocess, "run", counting):
            first = deploy_hot.git_baselines("overlay.js")
            first_calls = len(calls)
            calls.clear()
            second = deploy_hot.git_baselines("overlay.js")
            second_calls = len(calls)
        self.assertEqual(first, second, "记忆化不改变基线字节")
        self.assertLess(second_calls, first_calls, "第二次调用不再重复仓库级 rev-parse/merge-base")

    def test_install_file_refuses_unverified_candidate_and_keeps_runtime_untouched(self):
        data = b"var never_verified = 1;\n"
        step = {"name": "overlay.js", "action": "deploy", "work": data, "run": None}
        state, detail = deploy_hot.install_file(step, self.work, "issue-22", "20261216-000000", _ok_check)
        self.assertEqual(state, "unverified")
        self.assertIn("写盘阻断", detail)
        self.assertEqual(list(self.work.iterdir()), [], "运行文件保持原样，不留备份与临时文件")
        deploy_hot._mark_install_ready("overlay.js", data, deploy_hot._verifier_fingerprint())
        step_run = {"name": "overlay.js", "action": "deploy", "work": data, "run": None}
        state2, detail2 = deploy_hot.install_file(step_run, self.work, "issue-22", "20261216-000001", _ok_check)
        self.assertEqual(state2, "ok", detail2)
        self.assertEqual((self.work / "overlay.js").read_bytes(), data)


if __name__ == "__main__":
    unittest.main()
