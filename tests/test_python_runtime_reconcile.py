# -*- coding: utf-8 -*-
"""python_path 来源标记与过期路径自愈（specs/managed-python-runtime.md §2–§3，WP02）。

根因（evidence/WP01/repro-stale-path.py 已复现）：save_runtime_config 把解释器写进
defaults（setdefault 只填缺失）——托管资源 r1→r2 切换/清理后 config 里残留死路径，
主桥/更新器 ENOENT 永久卡死，SessionStart 无修复路径。本文件锁定修复后的合同：
- 来源标记 python_path_source：auto=自动写入可跟随；缺省=legacy/unknown 视作可能是手写，绝不自动覆盖；
  manual=显式 custom，永不自动覆盖。
- 过期自愈只发生在「unknown + 已消失 + 与当前已验证托管入口同属一个 preinstalled-tools 发布根」。
"""
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import runtime_lock  # noqa: E402


def write_config(runtime, obj):
    (runtime / "config.json").write_text(json.dumps(obj), encoding="utf-8")


def read_config(runtime):
    return json.loads((runtime / "config.json").read_text(encoding="utf-8"))


class StableManagedPythonTests(unittest.TestCase):
    """宿主托管入口判定：三条判据缺一不可（HOST-CONTRACT HC3）。"""

    def setUp(self):
        self._saved_env = {k: os.environ.get(k) for k in ("PATH", "ZCODE_PREINSTALLED_TOOLS_AVAILABLE")}
        self.exe = sys.executable

    def tearDown(self):
        for k, v in self._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def _bind(self, tmp, real_executable_in_tree=True):
        """构造 <tmp>/preinstalled-tools/production/{bin,tools/python/versions/r1/overlay} 形态。"""
        bin_dir = tmp / "preinstalled-tools" / "production" / "bin"
        bin_dir.mkdir(parents=True)
        exe_name = "zcode-python.exe" if os.name == "nt" else "zcode-python"
        (bin_dir / exe_name).write_bytes(b"")
        overlay = tmp / "preinstalled-tools" / "production" / "tools" / "python" / "versions" / "r1" / "overlay"
        overlay.mkdir(parents=True)
        if real_executable_in_tree:
            (overlay / ("python.exe" if os.name == "nt" else "python")).write_bytes(b"")
        os.environ["ZCODE_PREINSTALLED_TOOLS_AVAILABLE"] = "1"
        os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ.get("PATH", "")
        return bin_dir / exe_name, overlay / ("python.exe" if os.name == "nt" else "python")

    def test_returns_entry_when_env_path_and_binding_all_hold(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            entry, overlay_exe = self._bind(tmp)
            # 把 sys.executable 换成托管树内的真实文件路径（观察事实绑定）
            got = runtime_lock.stable_managed_python(executable=str(overlay_exe))
            self.assertEqual(got, str(entry))

    def test_none_without_engine_marker(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            entry, overlay_exe = self._bind(tmp)
            os.environ.pop("ZCODE_PREINSTALLED_TOOLS_AVAILABLE", None)
            self.assertIsNone(runtime_lock.stable_managed_python(executable=str(overlay_exe)))

    def test_none_when_entry_missing_from_path_head(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            _, overlay_exe = self._bind(tmp)
            (tmp / "preinstalled-tools" / "production" / "bin" /
             ("zcode-python.exe" if os.name == "nt" else "zcode-python")).unlink()
            self.assertIsNone(runtime_lock.stable_managed_python(executable=str(overlay_exe)))

    def test_none_when_executable_outside_managed_tree(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self._bind(tmp)
            outsider = tmp / "elsewhere" / ("python.exe" if os.name == "nt" else "python")
            outsider.parent.mkdir(parents=True)
            outsider.write_bytes(b"")
            self.assertIsNone(runtime_lock.stable_managed_python(executable=str(outsider)))

    def test_binding_and_root_checks_are_case_insensitive_on_windows(self):
        # A8-F2：Windows ntpath.commonpath 保留首参大小写，PATH[0]（env casing）与
        # sys.executable（盘上 casing）大小写不同时不得假阴性
        if os.name != "nt":
            self.skipTest("Windows casing semantics")
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            entry, overlay_exe = self._bind(tmp)
            # 用大写/小写混排的路径重放：PATH 头与 executable 各取不同 casing
            # Windows 文件系统大小写不敏感：把 executable 整段换大写（isfile 仍真），
            # PATH[0] 保持原 casing——修复前 commonpath 保留首参 casing 会判「不在树内」
            upper_exe = str(overlay_exe).upper()
            self.assertTrue(os.path.isfile(upper_exe))
            got = runtime_lock.stable_managed_python(executable=upper_exe)
            self.assertEqual(got, str(entry), "大小写差异不得削弱绑定判定")

    def test_empty_path_head_is_ignored(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            _, overlay_exe = self._bind(tmp)
            os.environ["PATH"] = os.pathsep + os.environ["PATH"]  # 首项为空
            self.assertIsNone(runtime_lock.stable_managed_python(executable=str(overlay_exe)))

    def test_entry_path_answers_presence_independently_of_binding(self):
        """入口在不在 ≠ 本进程是不是它拉起的：系统解释器执行时 stable 判 None，入口路径照给。"""
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            entry, _ = self._bind(tmp)
            outsider = tmp / "elsewhere" / ("python.exe" if os.name == "nt" else "python")
            outsider.parent.mkdir(parents=True)
            outsider.write_bytes(b"")
            self.assertIsNone(runtime_lock.stable_managed_python(executable=str(outsider)))
            self.assertEqual(runtime_lock.managed_entry_path(), str(entry))

    def test_entry_path_none_without_marker_or_entry(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            entry, _ = self._bind(tmp)
            os.environ.pop("ZCODE_PREINSTALLED_TOOLS_AVAILABLE", None)
            self.assertIsNone(runtime_lock.managed_entry_path())
            os.environ["ZCODE_PREINSTALLED_TOOLS_AVAILABLE"] = "1"
            Path(entry).unlink()
            self.assertIsNone(runtime_lock.managed_entry_path())

    def test_entry_path_requires_preinstalled_tools_release_root(self):
        # 入口在 PATH 首项、但首项不在 preinstalled-tools/<release>/bin 下：两个探测都不认
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            bin_dir = tmp / "somewhere" / "bin"
            bin_dir.mkdir(parents=True)
            entry = bin_dir / ("zcode-python.exe" if os.name == "nt" else "zcode-python")
            entry.write_bytes(b"")
            os.environ["ZCODE_PREINSTALLED_TOOLS_AVAILABLE"] = "1"
            os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ.get("PATH", "")
            self.assertIsNone(runtime_lock.managed_entry_path())
            self.assertIsNone(runtime_lock.stable_managed_python(executable=str(entry)))


class ReconcilePythonPathTests(unittest.TestCase):
    """锁内按来源判定 python_path 跟随/保留（update_config 语义不动，独立入口）。"""

    SHIM = os.path.join("%TEMP%", "preinstalled-tools", "production", "bin",
                        "zcode-python.exe" if os.name == "nt" else "zcode-python").replace("%TEMP%", tempfile.gettempdir())
    R1 = os.path.join(tempfile.gettempdir(), "preinstalled-tools", "production", "tools", "python",
                      "versions", "r1", "overlay", "python.exe" if os.name == "nt" else "python")
    SYSTEM = os.path.join(tempfile.gettempdir(), "elsewhere", "Python312", "python.exe" if os.name == "nt" else "python3")

    def setUp(self):
        # 夹具路径落在共享系统 TEMP（用于和真实托管形态同构）；先清掉别的用例留下的同名文件防串场
        for stale in (self.R1, self.SYSTEM, self.SYSTEM + ".dead", self.SYSTEM + ".user-dead"):
            try:
                os.unlink(stale)
            except OSError:
                pass

    def tearDown(self):
        for stale in (self.R1, self.SYSTEM, self.SYSTEM + ".dead", self.SYSTEM + ".user-dead"):
            try:
                os.unlink(stale)
            except OSError:
                pass

    def reconcile(self, runtime, executing="EXEC", managed=None, extra=None):
        return runtime_lock.reconcile_python_path(runtime, executing, managed, extra)

    def test_missing_value_fills_executing_with_auto_marker(self):
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            self.assertTrue(self.reconcile(rt, executing=self.SYSTEM, managed=None))
            cfg = read_config(rt)
            self.assertEqual(cfg["python_path"], self.SYSTEM)
            self.assertEqual(cfg["python_path_source"], "auto")

    def test_blank_value_fills(self):
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            write_config(rt, {"python_path": "  "})
            self.reconcile(rt, executing=self.SYSTEM)
            self.assertEqual(read_config(rt)["python_path"], self.SYSTEM)

    def test_auto_marked_follows_new_managed_value(self):
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            write_config(rt, {"python_path": self.R1, "python_path_source": "auto"})
            self.assertTrue(self.reconcile(rt, executing=self.SYSTEM, managed=self.SHIM))
            cfg = read_config(rt)
            self.assertEqual(cfg["python_path"], self.SHIM)  # 托管稳定入口优先于执行解释器
            self.assertEqual(cfg["python_path_source"], "auto")

    def test_auto_marked_follows_executing_when_no_managed_and_old_dead(self):
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            write_config(rt, {"python_path": self.SHIM, "python_path_source": "auto"})  # SHIM 不存在
            self.reconcile(rt, executing=self.SYSTEM, managed=None)
            self.assertEqual(read_config(rt)["python_path"], self.SYSTEM)

    def test_auto_marked_alive_value_kept_when_no_managed(self):
        # 本会话经系统解释器跑 hook、旧记录（托管入口）仍存活：保持不降级不churn
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            alive = os.path.join(tempfile.gettempdir(), "preinstalled-tools", "production", "bin",
                                 "zcode-python.exe" if os.name == "nt" else "zcode-python")
            Path(alive).parent.mkdir(parents=True, exist_ok=True)
            Path(alive).write_bytes(b"")
            self.addCleanup(lambda: os.path.exists(alive) and os.unlink(alive))
            write_config(rt, {"python_path": alive, "python_path_source": "auto"})
            result = self.reconcile(rt, executing=self.SYSTEM, managed=None)
            self.assertFalse(result.changed)
            self.assertEqual(read_config(rt)["python_path"], alive)

    def test_legacy_alive_value_is_never_touched(self):
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            Path(self.R1).parent.mkdir(parents=True, exist_ok=True)
            Path(self.R1).write_bytes(b"")  # 真实存在：unknown + alive → 绝不自动覆盖
            write_config(rt, {"python_path": self.R1})  # 无标记=unknown（可能手写）
            result = self.reconcile(rt, executing=self.SYSTEM, managed=self.SHIM)
            self.assertFalse(result.changed)
            self.assertEqual(result.action, "keep")
            cfg = read_config(rt)
            self.assertEqual(cfg["python_path"], self.R1)
            self.assertNotIn("python_path_source", cfg)

    def test_legacy_dead_managed_shaped_value_migrates_to_stable_entry(self):
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            write_config(rt, {"python_path": self.R1})  # 已消失 + 在托管发布根内
            self.assertTrue(self.reconcile(rt, executing=self.SYSTEM, managed=self.SHIM))
            cfg = read_config(rt)
            self.assertEqual(cfg["python_path"], self.SHIM)
            self.assertEqual(cfg["python_path_source"], "auto")

    def test_legacy_dead_outside_managed_root_is_kept_and_reported(self):
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            write_config(rt, {"python_path": self.SYSTEM + ".dead"})
            result = self.reconcile(rt, executing=self.SYSTEM, managed=self.SHIM)
            self.assertFalse(result.changed)
            cfg = read_config(rt)
            self.assertEqual(cfg["python_path"], self.SYSTEM + ".dead")
            self.assertEqual(result.action, "keep_stale_unknown")

    def test_manual_marked_custom_is_never_overwritten_even_when_dead(self):
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            dead = self.SYSTEM + ".user-dead"
            write_config(rt, {"python_path": dead, "python_path_source": "manual"})
            result = self.reconcile(rt, executing=self.SYSTEM, managed=self.SHIM)
            self.assertFalse(result.changed)
            self.assertEqual(result.action, "keep_custom")
            self.assertEqual(read_config(rt)["python_path"], dead)

    def test_unknown_source_marker_treated_as_legacy(self):
        # 只有 auto 跟随、manual 受保护；未知标记按 legacy 处理——dead+托管形态同样可迁移
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            write_config(rt, {"python_path": self.R1, "python_path_source": "wat"})
            result = self.reconcile(rt, executing=self.SYSTEM, managed=self.SHIM)
            self.assertTrue(result.changed)
            self.assertEqual(result.action, "migrate_stale_managed")
            self.assertEqual(read_config(rt)["python_path"], self.SHIM)

    def test_extra_changes_apply_in_same_transaction(self):
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            write_config(rt, {"python_path": self.R1})
            self.reconcile(rt, executing=self.SYSTEM, managed=self.SHIM,
                           extra={"asar_path": "/x/app.asar"})
            cfg = read_config(rt)
            self.assertEqual(cfg["asar_path"], "/x/app.asar")
            self.assertEqual(cfg["python_path"], self.SHIM)

    def test_idempotent_second_run_changes_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            self.reconcile(rt, executing=self.SYSTEM, managed=self.SHIM, extra={"asar_path": "/a"})
            self.assertFalse(self.reconcile(rt, executing=self.SYSTEM, managed=self.SHIM,
                                            extra={"asar_path": "/a"}).changed)
            cfg = read_config(rt)
            self.assertEqual(cfg["python_path"], self.SHIM)
            self.assertEqual(cfg["asar_path"], "/a")

    def test_corrupt_config_is_not_rebuilt(self):
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            (rt / "config.json").write_text("{not json", encoding="utf-8")
            with self.assertRaises(ValueError):
                self.reconcile(rt, executing=self.SYSTEM)
            self.assertEqual((rt / "config.json").read_text(encoding="utf-8"), "{not json")

    def test_existing_mode_survives_atomic_write(self):
        if os.name == "nt":
            self.skipTest("POSIX permissions")
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            cfg_file = rt / "config.json"
            cfg_file.write_text(json.dumps({"python_path": self.R1}), encoding="utf-8")
            cfg_file.chmod(0o600)
            self.reconcile(rt, executing=self.SYSTEM, managed=self.SHIM)
            import stat as stat_mod
            self.assertEqual(stat_mod.S_IMODE(cfg_file.stat().st_mode), 0o600)

    def test_concurrent_reconciles_keep_both_fields(self):
        import threading
        with tempfile.TemporaryDirectory() as d:
            rt = Path(d)
            write_config(rt, {"python_path": self.R1, "keep_me": 1})
            errs = []

            def worker(key, val):
                try:
                    self.reconcile(rt, executing=self.SYSTEM, managed=self.SHIM, extra={key: val})
                except Exception as exc:  # pragma: no cover
                    errs.append(exc)

            threads = [threading.Thread(target=worker, args=("f%d" % i, i)) for i in range(6)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=30)
            self.assertEqual(errs, [])
            cfg = read_config(rt)
            self.assertEqual(cfg["python_path"], self.SHIM)
            self.assertEqual({k: cfg[k] for k in cfg if k.startswith("f")}, {"f%d" % i: i for i in range(6)})
            self.assertEqual(cfg["keep_me"], 1)


class SaveRuntimeConfigIntegrationTests(unittest.TestCase):
    """overlay_install.save_runtime_config 接入 reconcile 后的端到端语义（r1→r2 场景）。"""

    def test_stale_r1_is_repaired_when_hook_runs_under_r2_managed(self):
        sys.path.insert(0, str(ROOT / "plugins" / "zcode-token-usage-statusbar"))
        try:
            import overlay_install
        finally:
            sys.path.pop(0)
        # 形态必须与宿主一致：<根>/preinstalled-tools/<release>/{bin,tools/python/versions/...}
        root = tempfile.mkdtemp(prefix="zrepro-managed-")
        self.addCleanup(shutil.rmtree, root, ignore_errors=True)
        R1 = os.path.join(root, "preinstalled-tools", "production", "tools", "python",
                          "versions", "r1", "overlay", "python.exe" if os.name == "nt" else "python")
        SHIM = os.path.join(root, "preinstalled-tools", "production", "bin",
                            "zcode-python.exe" if os.name == "nt" else "zcode-python")
        calls = {}
        real_reconcile = overlay_install.reconcile_python_path

        def fake_reconcile(runtime, executing, managed=None, extra=None):
            calls.update(executing=executing, managed=managed, extra=extra)
            return real_reconcile(runtime, executing, managed, extra)

        orig_detect = overlay_install.stable_managed_python
        overlay_install.reconcile_python_path = fake_reconcile
        overlay_install.stable_managed_python = lambda: SHIM  # 模拟 hook 跑在已验证托管入口下
        try:
            with tempfile.TemporaryDirectory() as d:
                rt = Path(d)
                write_config(rt, {"python_path": R1})
                pi = type("PI", (), {"ASAR": rt / "app.asar"})()
                ok = overlay_install.save_runtime_config(str(rt), pi)
                self.assertTrue(ok)
                self.assertEqual(calls["managed"], SHIM)
                cfg = read_config(rt)
                self.assertEqual(cfg["asar_path"], str(rt / "app.asar"))
                self.assertEqual(cfg["python_path"], SHIM)
                self.assertEqual(cfg["python_path_source"], "auto")
        finally:
            overlay_install.reconcile_python_path = real_reconcile
            overlay_install.stable_managed_python = orig_detect

    def test_no_managed_context_keeps_unknown_alive_value(self):
        sys.path.insert(0, str(ROOT / "plugins" / "zcode-token-usage-statusbar"))
        try:
            import overlay_install
        finally:
            sys.path.pop(0)
        LEGACY = os.path.join(tempfile.gettempdir(), "zrepro-elsewhere", "python.exe" if os.name == "nt" else "python3")
        Path(LEGACY).parent.mkdir(parents=True, exist_ok=True)
        Path(LEGACY).write_bytes(b"")
        orig_detect = overlay_install.stable_managed_python
        overlay_install.stable_managed_python = lambda: None  # 无托管上下文（普通系统解释器执行 hook）
        try:
            with tempfile.TemporaryDirectory() as d:
                rt = Path(d)
                write_config(rt, {"python_path": LEGACY})
                pi = type("PI", (), {"ASAR": rt / "app.asar"})()
                ok = overlay_install.save_runtime_config(str(rt), pi)
                self.assertTrue(ok)
                cfg = read_config(rt)
                self.assertEqual(cfg["python_path"], LEGACY)  # unknown+alive 保留
                self.assertNotIn("python_path_source", cfg)
        finally:
            overlay_install.stable_managed_python = orig_detect


if __name__ == "__main__":
    unittest.main()
