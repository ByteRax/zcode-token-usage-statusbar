# -*- coding: utf-8 -*-
"""可信同步与主进程业务域的代际协议（H4）：overlay_install.py 的 sync 写完运行文件后发布就绪清单、
卸载清掉代际缓存；runtime_lock.process_alive。全部在临时目录里完成，不碰真实运行目录。

发布条件（四条全成立才发）：这次没有换引导层、热更没有被显式关闭、有运行中的监督核（以它自己落盘的
证据为准）、它登记的组文件集与磁盘引导层一致。不满足时文件照常同步，只在 stderr 说明「重启后生效」。"""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module   # noqa: E402

PLUGIN = ROOT / "plugins" / "zcode-token-usage-statusbar"
INSTALLER = load_module("main_gen_sync_overlay_install", PLUGIN / "overlay_install.py")
RL = load_module("main_gen_sync_runtime_lock", ROOT / "runtime_lock.py")

BOOTSTRAP = (
    "const MAIN_DOMAINS = [\n"
    "  { id: \"git\", files: [\"domain-git.cjs\"], services: [\"LOG\", \"fs\"], deps: { execFile } },\n"
    "  { id: \"duo\", files: [\"domain-turn-text.cjs\", \"domain-release-notes.cjs\"], deps: { HERE } },\n"
    "];\n"
)
READY = ".main-gen/ready"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def evidence(runtime, groups, pid=4242):
    """监督核落盘证据的最小形状（按盘上真实字节列各组的文件）。"""
    rows = {}
    for group, names in groups.items():
        rows[group] = {"state": "ACTIVE", "reason": "", "generation": 1, "transactionId": "boot-1", "source": "boot",
                       "digest": "boot", "files": [{"name": name, "sha256": "boot", "size": 0} for name in names],
                       "pending": None, "lastOutcome": None}
    data = {"schema": 1, "abi": 1, "runtimeInstanceId": "inst-1", "identity": {"pid": pid, "startedAt": 7},
            "state": "ACTIVE", "reload": {"allowed": True}, "groups": rows}
    path = runtime / ".main-gen" / "evidence.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def manifests(runtime):
    ready = runtime / READY
    return {path.stem: json.loads(path.read_text(encoding="utf-8")) for path in sorted(ready.glob("*.json"))} \
        if ready.is_dir() else {}


class PublishDomainManifestsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.runtime = Path(temporary.name) / "runtime"
        self.runtime.mkdir()
        (self.runtime / "inject-main.cjs").write_text(BOOTSTRAP, encoding="utf-8")
        for name in ("domain-git.cjs", "domain-turn-text.cjs", "domain-release-notes.cjs"):
            (self.runtime / name).write_bytes(("new:" + name).encode("utf-8"))
        self.alive = self.enterContext(mock.patch.object(INSTALLER, "process_alive", return_value=True))

    GROUPS = {"git": ["domain-git.cjs"], "duo": ["domain-turn-text.cjs", "domain-release-notes.cjs"]}

    def publish(self, changed, running="default", pid=4242, alive=True):
        """running=None 表示没有监督核证据；否则按给定登记写证据（缺省与磁盘引导层一致）。"""
        shutil.rmtree(self.runtime / ".main-gen", ignore_errors=True)
        if running is not None:
            evidence(self.runtime, self.GROUPS if running == "default" else running, pid)
        self.alive.return_value = alive
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            outcome = INSTALLER._publish_domain_manifests(self.runtime, changed)
        return outcome, err.getvalue()

    def test_a_touched_group_gets_one_manifest_listing_the_whole_group(self):
        outcome, err = self.publish(["domain-git.cjs", "domain-turn-text.cjs"])
        self.assertEqual(sorted(outcome), ["duo", "git"])
        self.assertRegex(outcome["git"], r"^gen-\d{8}-\d{6}-[0-9a-f]{6}$")
        published = manifests(self.runtime)
        self.assertEqual(sorted(published), ["duo", "git"], "动到的组各一份；没动到的组不发")
        git = published["git"]
        self.assertEqual((git["schema"], git["group"], git["source"], git["transactionId"]), (1, "git", "deploy", outcome["git"]))
        self.assertEqual(git["files"], [{"name": "domain-git.cjs", "sha256": sha256(b"new:domain-git.cjs")}])
        self.assertEqual([item["name"] for item in published["duo"]["files"]],
                         ["domain-turn-text.cjs", "domain-release-notes.cjs"], "清单按引导层登记顺序列全组")
        self.assertIn(f"业务域 git：已发布就绪清单（{outcome['git']}）", err)
        self.assertNotIn("没有发布就绪清单", err)

    def test_a_bootstrap_change_a_closed_hot_reload_or_no_running_supervisor_publishes_nothing(self):
        cases = (
            ("引导层换了", ["inject-main.cjs", "domain-git.cjs"], {}, True, "引导层已变化，当前进程不是这套登记"),
            ("监督核换了", ["main-supervisor.cjs", "domain-git.cjs"], {}, True, "引导层已变化，当前进程不是这套登记"),
            ("热更关闭", ["domain-git.cjs"], {}, True, "热更已显式关闭"),
            ("没有监督核的证据", ["domain-git.cjs"], None, True, "没有运行中的主进程监督核"),
            ("写证据的进程已退出", ["domain-git.cjs"], "default", False, "没有运行中的主进程监督核"),
            ("证据里的进程号不合法", ["domain-git.cjs"], "default", True, "没有运行中的主进程监督核"),
        )
        for label, changed, running, alive, why in cases:
            with self.subTest(case=label):
                if label == "热更关闭":
                    (self.runtime / "config.json").write_text(json.dumps({"hot_reload": False}), encoding="utf-8")
                if label == "证据里的进程号不合法":
                    running, pid = {"git": ["domain-git.cjs"]}, 0
                else:
                    pid = 4242
                outcome, err = self.publish(changed, running, pid, alive)
                self.assertEqual(outcome, {"git": why})
                self.assertEqual(manifests(self.runtime), {}, "文件照常同步，但没有清单：不会被热加载")
                self.assertIn(f"业务域 git：没有发布就绪清单（{why}），重启后生效", err)
                (self.runtime / "config.json").unlink(missing_ok=True)

    def test_a_running_bootstrap_with_another_group_file_set_publishes_nothing(self):
        outcome, err = self.publish(["domain-turn-text.cjs"], running={"git": ["domain-git.cjs"], "duo": ["domain-turn-text.cjs"]})
        self.assertEqual(outcome["duo"], "运行中的引导层登记的组文件集与磁盘上的不同")
        self.assertEqual(manifests(self.runtime), {})

    def test_a_bootstrap_without_a_supervisor_or_untouched_groups_are_ignored(self):
        (self.runtime / "inject-main.cjs").write_text("const loadedHashes = {};\n", encoding="utf-8")
        self.assertEqual(INSTALLER._publish_domain_manifests(self.runtime, ["domain-git.cjs"]), {})
        (self.runtime / "inject-main.cjs").write_text(BOOTSTRAP, encoding="utf-8")
        outcome, err = self.publish(["overlay.js"])
        self.assertEqual((outcome, manifests(self.runtime), err), ({}, {}, ""))
        outcome, err = self.publish([], running=None)
        self.assertEqual((outcome, err), ({}, ""), "没有动到任何域：连证据都不必读")

    def test_a_failed_publish_is_reported_not_raised_and_leaves_no_manifest(self):
        (self.runtime / "domain-release-notes.cjs").unlink()
        outcome, err = self.publish(["domain-git.cjs", "domain-turn-text.cjs"])
        self.assertIn("就绪清单没有写成", outcome["duo"])
        self.assertRegex(outcome["git"], r"^gen-")
        self.assertEqual(sorted(manifests(self.runtime)), ["git"], "别的组不受牵连")

    def test_unreadable_evidence_counts_as_no_running_supervisor(self):
        (self.runtime / ".main-gen").mkdir(parents=True, exist_ok=True)
        (self.runtime / ".main-gen" / "evidence.json").write_text("{ not json", encoding="utf-8")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            outcome = INSTALLER._publish_domain_manifests(self.runtime, ["domain-git.cjs"])
        self.assertEqual(outcome, {"git": "没有运行中的主进程监督核"})
        self.assertEqual(manifests(self.runtime), {})


class SyncRuntimeDomainTests(unittest.TestCase):
    """整条可信同步：第一次同步装好带监督核的引导层；之后只改域文件的那次同步发布清单，返回报告形状不变。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.plugin, self.runtime = self.root / "plugin", self.root / "runtime"
        for folder, value in ((".zcode-plugin", "1.0.0"), (".claude-plugin", "9.0.0")):
            target = self.plugin / folder / "plugin.json"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(json.dumps({"version": value}), encoding="utf-8")
        for name in INSTALLER.RUNTIME_FILES:
            target = self.plugin / name
            target.write_bytes((BOOTSTRAP if name == "inject-main.cjs" else "original:" + name).encode("utf-8"))
        self.enterContext(mock.patch.object(INSTALLER, "PLUGIN_ROOT", self.plugin))
        @contextlib.contextmanager
        def fixture_verifier(runtime, target_asar=None):
            yield lambda: None
        self.enterContext(mock.patch.object(INSTALLER, "_sync_verifier", fixture_verifier))
        notice_spec = importlib.util.spec_from_file_location("main_gen_sync_restart_notice", PLUGIN / "restart_notice.py")
        notice = importlib.util.module_from_spec(notice_spec)
        notice_spec.loader.exec_module(notice)
        self.enterContext(mock.patch.dict(sys.modules, {"restart_notice": notice}))
        self.enterContext(mock.patch.object(notice, "installation_status", return_value=True))
        self.alive = self.enterContext(mock.patch.object(INSTALLER, "process_alive", return_value=True))

    def sync(self):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            result = INSTALLER.sync_runtime(self.runtime)
        return result, out.getvalue(), err.getvalue()

    def recorded(self):
        return json.loads((self.runtime / "plugin-runtime.json").read_text(encoding="utf-8"))

    def test_the_first_sync_installs_the_bootstrap_without_publishing(self):
        result, out, err = self.sync()
        self.assertIn("inject-main.cjs", result["changed"], "引导层是这次装上的")
        self.assertFalse((self.runtime / ".main-gen").exists(), "引导层变了：没有当前进程可换代，不发清单")
        self.assertEqual(out, "")
        self.assertEqual(err.splitlines(), ["[zusage-plugin] 业务域 duo、git：没有发布就绪清单（引导层已变化，当前进程不是这套登记），重启后生效"],
                         "引导层是这次装上的：各域合成一行说明，不逐组刷屏")
        self.assertEqual(self.recorded(), result, "返回报告与落盘记录一致")

    def test_a_domain_only_sync_publishes_a_manifest_and_keeps_the_report_shape(self):
        self.sync()
        evidence(self.runtime, {"git": ["domain-git.cjs"], "duo": ["domain-turn-text.cjs", "domain-release-notes.cjs"]})
        (self.plugin / "domain-git.cjs").write_bytes(b"fixed:domain-git.cjs")
        result, out, err = self.sync()
        self.assertEqual(result["changed"], ["domain-git.cjs"])
        self.assertEqual(self.recorded(), result, "发布结果不进 sync 的返回报告：报告形状不变")
        published = manifests(self.runtime)
        self.assertEqual(sorted(published), ["git"], "只给动到的组发清单")
        self.assertEqual(published["git"]["files"], [{"name": "domain-git.cjs", "sha256": sha256(b"fixed:domain-git.cjs")}])
        self.assertEqual((self.runtime / "domain-git.cjs").read_bytes(), b"fixed:domain-git.cjs")
        self.assertIn("已发布就绪清单", err)
        marker = json.loads((self.runtime / ".plugin-restart-required").read_text(encoding="utf-8"))
        self.assertIn("domain-git.cjs", marker["hashes"], "重启标记照常记着域文件：换代提交后才由主进程销账")

    def test_a_preserved_domain_file_is_never_published(self):
        # 运行目录里的域文件被人热修过（与记录的 hash 不同）：可信同步保留它，也就没有「这次动到的组」
        self.sync()
        evidence(self.runtime, {"git": ["domain-git.cjs"], "duo": ["domain-turn-text.cjs", "domain-release-notes.cjs"]})
        (self.runtime / "domain-git.cjs").write_bytes(b"hand-fix\n")
        (self.plugin / "domain-git.cjs").write_bytes(b"release:domain-git.cjs")
        result, _out, err = self.sync()
        self.assertEqual(result["preserved"], ["domain-git.cjs"])
        self.assertEqual(manifests(self.runtime), {})
        self.assertNotIn("业务域", err)

    def test_a_sync_while_hot_reload_is_off_deploys_files_only(self):
        self.sync()
        evidence(self.runtime, {"git": ["domain-git.cjs"], "duo": ["domain-turn-text.cjs", "domain-release-notes.cjs"]})
        (self.runtime / "config.json").write_text(json.dumps({"hot_reload": False}), encoding="utf-8")
        (self.plugin / "domain-git.cjs").write_bytes(b"fixed:domain-git.cjs")
        _result, _out, err = self.sync()
        self.assertEqual((self.runtime / "domain-git.cjs").read_bytes(), b"fixed:domain-git.cjs")
        self.assertEqual(manifests(self.runtime), {}, "禁用热更时仅保留部署待重启状态")
        self.assertIn("热更已显式关闭", err)


class RemoveMainGenTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.runtime = Path(temporary.name) / "runtime"
        self.runtime.mkdir()
        (self.runtime / "config.json").write_text("{}", encoding="utf-8")
        (self.runtime / "domain-git.cjs").write_bytes(b"x")
        cache = self.runtime / ".main-gen" / "git" / "boot-1"
        cache.mkdir(parents=True)
        (cache / "domain-git.cjs").write_bytes(b"x")
        (self.runtime / ".main-gen" / "evidence.json").write_text("{}", encoding="utf-8")

    def test_remove_deletes_only_the_generation_cache(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            INSTALLER._remove_main_gen(self.runtime)
        self.assertFalse((self.runtime / ".main-gen").exists(), "插件自管的代际缓存随卸载清掉")
        self.assertEqual(sorted(path.name for path in self.runtime.iterdir()), ["config.json", "domain-git.cjs"], "不碰配置与运行文件")
        self.assertEqual(err.getvalue(), "")

    def test_remove_without_a_cache_is_a_no_op(self):
        INSTALLER._remove_main_gen(self.runtime)
        INSTALLER._remove_main_gen(self.runtime)
        INSTALLER._remove_main_gen(self.runtime / "nowhere")

    def test_a_symlinked_cache_root_is_unlinked_not_followed(self):
        if os.name == "nt":
            self.skipTest("建符号链接需要特权")
        elsewhere = Path(tempfile.mkdtemp()) / "precious"
        elsewhere.mkdir()
        (elsewhere / "keep.txt").write_text("keep", encoding="utf-8")
        link = self.runtime / ".main-gen"
        INSTALLER._remove_main_gen(self.runtime)
        try:
            link.symlink_to(elsewhere, target_is_directory=True)
        except (OSError, NotImplementedError):
            self.skipTest("本平台建不了符号链接")
        INSTALLER._remove_main_gen(self.runtime)
        self.assertFalse(link.is_symlink() and link.exists())
        self.assertEqual((elsewhere / "keep.txt").read_text(encoding="utf-8"), "keep", "不跟随符号链接")

    def test_a_failed_removal_is_reported_not_raised(self):
        err = io.StringIO()
        with mock.patch.object(INSTALLER.shutil, "rmtree", side_effect=OSError("busy")), contextlib.redirect_stderr(err):
            INSTALLER._remove_main_gen(self.runtime)
        self.assertIn("业务域缓存 .main-gen 没能清掉（busy）", err.getvalue())
        self.assertTrue((self.runtime / ".main-gen" / "evidence.json").exists())


class ProcessAliveTests(unittest.TestCase):
    def test_the_current_process_is_alive_and_a_finished_one_is_not(self):
        self.assertTrue(RL.process_alive(os.getpid()))
        child = __import__("subprocess").Popen([sys.executable, "-c", "pass"])
        child.wait()
        self.assertFalse(RL.process_alive(child.pid))
        for bad in (0, -1, None, True, "12"):
            self.assertFalse(RL.process_alive(bad), bad)

    def test_windows_opens_the_process_and_treats_access_denied_as_alive(self):
        import ctypes
        # 两段式调用契约（2026-12 修「已退出但句柄未关被报成存活」）：首选 QUERY|SYNCHRONIZE 打开再
        # Wait 判终止；打开被拒（err 5，如不归当前用户/受保护进程）时回退只读权限用退出码判。锁定
        # 四点：拿到句柄 → 活 + 真的 Wait + 恰好关一次；两段都拒（err 5）→ 活；非 5 错误 → 不在；
        # 回退路拿到句柄且退出码非 STILL_ACTIVE → 不在（这条让「退出码判死」不再依赖 err 5 的机器）。
        kernel32 = mock.Mock()
        kernel32.OpenProcess.side_effect = [ctypes.c_void_p(1234), None, None, None, None, ctypes.c_void_p(5678)]

        def fake_exit_code(_handle, ptr):
            ptr._obj.value = 0   # 已退出（0 ≠ STILL_ACTIVE）
            return 1
        kernel32.GetExitCodeProcess.side_effect = fake_exit_code
        dll = mock.patch.object(ctypes, "WinDLL", return_value=kernel32, create=True)   # 非 Windows 上没有 WinDLL / get_last_error
        errors = mock.patch.object(ctypes, "get_last_error", side_effect=[5, 5, 87, 5], create=True)
        with mock.patch.object(RL.os, "name", "nt"), dll, errors:
            self.assertTrue(RL.process_alive(4242), "句柄拿到：进程在，随后关句柄")
            # 钉死 Wait 契约：拿到句柄后必须真的等终止态——退化成「OpenProcess 成功即按活」时，
            # 真进程兜底测试在 Q|S 对已退出子进程被拒的机器上检不出来。
            kernel32.WaitForSingleObject.assert_called_once()
            self.assertEqual(kernel32.WaitForSingleObject.call_args.args[0].value, 1234)
            self.assertEqual(kernel32.WaitForSingleObject.call_args.args[1], 0)
            kernel32.CloseHandle.assert_called_once()
            self.assertEqual(kernel32.CloseHandle.call_args.args[0].value, 1234)
            self.assertTrue(RL.process_alive(4243), "两段都被拒（err 5）：进程在，只是不归当前用户")
            self.assertFalse(RL.process_alive(4244), "ERROR_INVALID_PARAMETER：没有这个进程")
            self.assertFalse(RL.process_alive(4245), "回退路拿到句柄、退出码非 STILL_ACTIVE：已退出")


if __name__ == "__main__":
    unittest.main()
