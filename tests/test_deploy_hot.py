# -*- coding: utf-8 -*-
"""scripts/deploy_hot.py 的行为测试：全部在临时目录里用替身完成，不碰真实运行目录、不起取证进程。

契约见 specs/dev-loop-speed.md「选择性部署」：相同跳过、领先拒写、写前比对不一致就停、
语法检查失败运行文件不动且不留备份、只读目标判受阻、替换被拒有界重试后如实报告、--node 接进语法
预检、冷文件拒收、没有 --reason 不部署。
"""
import contextlib
import io
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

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


class DeployHotPlanTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.work, self.run = Path(self._tmp.name) / "work", Path(self._tmp.name) / "run"
        self.work.mkdir()
        self.run.mkdir()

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


class DeployHotResidentPidsTests(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt" and Path(deploy_hot._WINDOWS_POWERSHELL).is_file(), "需要 Windows PowerShell")
    def test_windows_finds_the_serve_command_line(self):
        # 没有 pgrep 的平台按命令行筛进程：一个命令行里带「zusage.py serve」的假常驻进程必须被找到
        dummy = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)", "zusage.py", "serve"],
                                 stdin=subprocess.DEVNULL, creationflags=deploy_hot._NO_WINDOW)
        try:
            self.assertIn(dummy.pid, deploy_hot.resident_pids())
        finally:
            dummy.kill()
            dummy.wait(timeout=10)


class DeployHotMainTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.work, self.run = Path(self._tmp.name) / "work", Path(self._tmp.name) / "run"
        self.work.mkdir()
        self.run.mkdir()
        self.work_patch = mock.patch.object(deploy_hot, "ROOT", self.work)
        self.work_patch.start()
        self.addCleanup(self.work_patch.stop)

    def _main(self, argv, evidence=None, pids=None, check=_ok_check, baselines=None, run_dir=None):
        out, err = io.StringIO(), io.StringIO()
        injected = {}
        if check is not None:
            injected["check"] = check   # check=None：用脚本自己的语法预检（核对 --node 是否接到了它上面）
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = deploy_hot.main(
                list(argv), run_dir=run_dir or self.run,
                baseline_of=lambda name: (baselines or {}).get(name, []),
                evidence=evidence or (lambda node, port: (False, "调试端口 9229 不可达")),
                pids=pids or (lambda: None), **injected)
        return code, out.getvalue()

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
        buckets = (set(deploy_hot.HOT_FILES) | set(deploy_hot.COLD_FILES) | set(deploy_hot.SYNC_ONLY_FILES)
                   | set(deploy_hot.PLUGIN_COLD_FILES) | set(deploy_hot.PLUGIN_VIEW_FILES) | set(deploy_hot.NONDEPLOY_FILES))
        top_level_code = {n for n in ledger if "/" not in n and n.endswith((".cjs", ".js", ".py"))}
        self.assertTrue(top_level_code <= buckets, "未分类的台账文件: " + ", ".join(sorted(top_level_code - buckets)))
        # 关键成员落位抽查（⊆ 断言因 NONDEPLOY 为余集而对「有无分类」恒真，此处钉实质归类）
        self.assertIn("overlay.js", deploy_hot.HOT_FILES)
        self.assertIn("inject-main.cjs", deploy_hot.COLD_FILES)
        self.assertIn("runtime_lock.py", deploy_hot.SYNC_ONLY_FILES)
        self.assertIn("README.md", deploy_hot.NONDEPLOY_FILES)
        self.assertIn(".zcode-plugin/plugin.json", deploy_hot.NONDEPLOY_FILES)
        # 类别互斥：一个文件只属于一个类别
        overlap = ((set(deploy_hot.HOT_FILES) & set(deploy_hot.COLD_FILES))
                   | (set(deploy_hot.HOT_FILES) & set(deploy_hot.SYNC_ONLY_FILES))
                   | (set(deploy_hot.COLD_FILES) & set(deploy_hot.SYNC_ONLY_FILES))
                   | (set(deploy_hot.HOT_FILES) & set(deploy_hot.PLUGIN_COLD_FILES))
                   | (set(deploy_hot.COLD_FILES) & set(deploy_hot.PLUGIN_COLD_FILES))
                   | (set(deploy_hot.PLUGIN_COLD_FILES) & set(deploy_hot.PLUGIN_VIEW_FILES)))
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


if __name__ == "__main__":
    unittest.main()
