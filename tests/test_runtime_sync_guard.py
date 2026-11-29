# -*- coding: utf-8 -*-
"""R1 的真实 Node 验收与 Python 同步集成；只使用临时 HOME/库存/运行时。"""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "plugins" / "zcode-token-usage-statusbar"


@unittest.skipUnless(shutil.which("node"), "需要 Node 运行真实离线验收")
class RuntimeSyncGuardTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.root / "home"
        self.storage = self.home / ".zcode" / "cli" / "plugins"
        self.storage.mkdir(parents=True)
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        self.plugin = self.root / "installed"
        (self.plugin / ".zcode-plugin").mkdir(parents=True)
        self.version = "1.1.0"
        self.write(self.plugin / ".zcode-plugin" / "plugin.json", {"name": "zcode-token-usage-statusbar", "version": self.version})
        spec = importlib.util.spec_from_file_location("sync_guard_installer", PLUGIN / "overlay_install.py")
        self.installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.installer)
        core_changed = {"inject-main.cjs", "overlay.js", "plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs"}
        for name in self.installer.RUNTIME_FILES:
            prefix = "# new package: " if name.endswith(".py") else "// new package: "
            data = (prefix + name + "\n").encode()
            (self.plugin / name).write_bytes(data)
            if name not in core_changed:
                (self.runtime / name).write_bytes(data)
        for name in ("plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs", "runtime_lock.py"):
            shutil.copy2(ROOT / name, self.runtime / name)
        self.source = {"source": "github", "repo": "ByteRax/zcode-token-usage-statusbar", "ref": "plugin-releases"}
        self.write(self.storage / "known_marketplaces.json", {"marketplaces": [
            {"id": "zusage-marketplace", "source": self.source}]})
        repo = self.source["repo"]
        base = "https://github.com/" + repo + "/releases/download/v1.1.0/"
        archive = {"name": "zcode-token-usage-statusbar-v1.1.0.zip", "size": 11,
                   "state": "uploaded", "browser_download_url": base + "zcode-token-usage-statusbar-v1.1.0.zip"}
        manifest_asset = {"name": "release-manifest.json", "size": 400,
                          "state": "uploaded", "browser_download_url": base + "release-manifest.json"}
        release = {"repository": repo, "version": "1.1.0", "tag": "v1.1.0", "archive": archive,
                   "manifest": manifest_asset, "url": "https://github.com/" + repo + "/releases/tag/v1.1.0"}
        manifest = {"schemaVersion": 1, "repository": repo, "version": "1.1.0", "tag": "v1.1.0",
                    "pluginId": "zcode-token-usage-statusbar@zusage-marketplace", "asset": {
                        "name": archive["name"], "size": 11, "sha256": hashlib.sha256(b"release zip").hexdigest()}}
        self.record = {"id": manifest["pluginId"], "scope": "user", "version": self.version,
                       "installPath": str(self.plugin), "source": {"source": "url", "type": "zip",
                        "url": archive["browser_download_url"], "sha256": manifest["asset"]["sha256"],
                        "path": "plugins/zcode-token-usage-statusbar", "stripRoot": False}}
        self.pending = {"pendingSync": True, "pendingVersion": "1.0.0", "pendingPid": 0,
                        "pendingRelease": {"release": release, "manifest": manifest,
                            "channel": {"kind": "release", "repository": repo, "source": self.source.copy()}}}
        self.save_state()
        # Windows 上 SystemRoot 缺失会让 node 验收子进程启动即崩（ncrypto CSPRNG 断言），
        # 清空环境时必须保留系统关键变量。
        windows_essentials = {name: os.environ[name] for name in
                              ("SystemRoot", "TEMP", "TMP") if os.name == "nt" and name in os.environ}
        patchers = (mock.patch.object(self.installer, "PLUGIN_ROOT", self.plugin),
                    mock.patch.object(Path, "home", return_value=self.home),
                    mock.patch.dict(os.environ, {"HOME": str(self.home), "USERPROFILE": str(self.home),
                        "ZUSAGE_PLUGIN_RUNTIME": str(self.runtime), "PYTHONDONTWRITEBYTECODE": "1",
                        "PATH": os.environ.get("PATH", ""), **windows_essentials}, clear=True))
        for patcher in patchers:
            patcher.start()
            self.addCleanup(patcher.stop)
        prev_pi = sys.modules.get("patch_install")
        def _restore_patch_install():
            while str(self.plugin) in sys.path:
                sys.path.remove(str(self.plugin))
            if prev_pi is None:
                sys.modules.pop("patch_install", None)
            else:
                sys.modules["patch_install"] = prev_pi
        self.addCleanup(_restore_patch_install)

    def write(self, path, value):
        path.write_text(json.dumps(value), encoding="utf-8")

    def save_state(self):
        self.write(self.storage / "installed_plugins.json", {"plugins": [self.record]})
        self.write(self.runtime / "plugin-update.json", self.pending)

    def sync(self):
        with contextlib.redirect_stderr(io.StringIO()):
            return self.installer.sync_runtime(self.runtime)

    def assert_rejected(self):
        before = {p.name: p.read_bytes() for p in self.runtime.iterdir() if p.is_file() and p.name != "plugin-runtime.lock"}
        with self.assertRaises((RuntimeError, ValueError)):
            self.sync()
        after = {p.name: p.read_bytes() for p in self.runtime.iterdir() if p.is_file() and p.name != "plugin-runtime.lock"}
        self.assertEqual(after, before)

    def test_all_sync_entries_reject_wrong_release_without_copying_updater(self):
        self.record["version"] = "1.2.0"
        self.write(self.plugin / ".zcode-plugin" / "plugin.json", {"name": "zcode-token-usage-statusbar", "version": "1.2.0"})
        self.save_state()
        self.assert_rejected()
        pi = mock.Mock()
        pi.ASAR = None   # 未解析到目标：sync 不应把 Mock 当 Path 用。
        with mock.patch.object(self.installer, "resolve_paths", return_value=(self.runtime, pi)), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            result = self.installer.run_hook()
        self.assertEqual(output.getvalue(), "")
        self.assertIn("自检失败", result["systemMessage"])
        pi.install.assert_not_called()
        for command in ("sync", "install"):
            with self.subTest(command=command), mock.patch.object(sys, "argv", ["overlay_install.py", command]), \
                    mock.patch.object(self.installer, "resolve_paths", return_value=(self.runtime, pi)), \
                    contextlib.redirect_stdout(io.StringIO()) as output, contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises((SystemExit, RuntimeError, ValueError)):
                    self.installer.main()
                self.assertEqual(output.getvalue(), "")
        self.assertEqual((self.runtime / "plugin-updater.cjs").read_bytes(), (ROOT / "plugin-updater.cjs").read_bytes())
        self.assertTrue(json.loads((self.runtime / "plugin-update.json").read_text())["pendingSync"])
        self.assertFalse((self.runtime / "overlay.js").exists())

    def test_live_pending_pid_blocks_even_with_valid_inventory(self):
        self.pending["pendingPid"] = os.getpid()
        self.save_state()
        self.assert_rejected()

    def test_legacy_release_pending_without_contract_is_rejected(self):
        self.pending = {"pendingSync": True}
        self.save_state()
        self.assert_rejected()

    def test_valid_pending_release_recovers_offline_without_catalog_or_cli(self):
        self.write(self.runtime / "config.json", {"plugin_auto_update": False})
        with mock.patch.object(subprocess, "Popen", wraps=subprocess.Popen) as spawn:
            result = self.sync()
        self.assertEqual(result["preserved"], [])
        self.assertEqual((self.runtime / "overlay.js").read_bytes(), (self.plugin / "overlay.js").read_bytes())
        self.assertTrue(spawn.called, "必须运行真实稳定 Node 验收入口")
        for call in spawn.call_args_list:
            self.assertEqual(call.args[0][1], "-e")
            self.assertIn("updater.verifyRuntimeSync", call.args[0][2])
            self.assertNotIn(str(self.plugin / "plugin-updater.cjs"), call.args[0])
        self.assertTrue(json.loads((self.runtime / "plugin-update.json").read_text())["pendingSync"])

    def test_hanging_bundled_executable_falls_back_to_path_node(self):
        # asar 旁的同名可执行文件能启动却挂起（外部应用、禁用 RunAsNode 的宿主等）：
        # 超时后须换 PATH 里的 node 重试，不能让 TimeoutExpired 冒泡中止同步；且本次同步
        # 只试一次——每次复核都重等超时会叠加超过调用方时限（更新器 30 秒、钩子 60 秒）。
        asar = self.root / "app" / "resources" / "app.asar"
        bundled = asar.parent.parent / ("MacOS/ZCode" if sys.platform == "darwin"
                                        else "ZCode.exe" if sys.platform == "win32" else "zcode")
        bundled.parent.mkdir(parents=True, exist_ok=True)
        bundled.write_bytes(b"hangs")
        os.environ["ZCODE_ASAR"] = str(asar)
        self.write(self.runtime / "config.json", {"plugin_auto_update": False})
        run, launched = self.installer._run_verifier, []
        def hang_bundled(command, env):
            launched.append(command[0])
            if command[0] == str(bundled):
                raise subprocess.TimeoutExpired(command, self.installer.VERIFY_TIMEOUT)
            return run(command, env)
        with mock.patch.object(self.installer, "_run_verifier", side_effect=hang_bundled):
            result = self.sync()
        self.assertEqual(result["preserved"], [])
        self.assertEqual((self.runtime / "overlay.js").read_bytes(), (self.plugin / "overlay.js").read_bytes())
        self.assertEqual(launched.count(str(bundled)), 1)
        self.assertEqual(set(launched[1:]), {shutil.which("node")})

    def test_registration_ref_or_inventory_hash_change_is_rejected(self):
        for change in ("ref", "hash", "path"):
            with self.subTest(change=change):
                if change == "ref":
                    source = dict(self.source, ref="different")
                    self.write(self.storage / "known_marketplaces.json", {"marketplaces": [
                        {"id": "zusage-marketplace", "source": source}]})
                elif change == "hash":
                    self.record["source"]["sha256"] = "0" * 64
                    self.save_state()
                else:
                    self.record["installPath"] = str(self.home)
                    self.save_state()
                self.assert_rejected()

    def test_pending_without_trusted_validator_never_uses_new_package_fallback(self):
        (self.runtime / "plugin-updater.cjs").unlink()
        shutil.copy2(ROOT / "plugin-updater.cjs", self.plugin / "plugin-updater.cjs")
        self.assert_rejected()

    def test_uncommitted_pending_version_cannot_sync_old_cache(self):
        self.record["version"] = "1.0.0"
        self.write(self.plugin / ".zcode-plugin" / "plugin.json", {"name": "zcode-token-usage-statusbar", "version": "1.0.0"})
        self.save_state()
        self.assert_rejected()

    def use_head_runtime(self):
        from tests.helpers.py_test_support import cached_head_bytes
        head_files = cached_head_bytes(ROOT, ("plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs"))
        for name, data in head_files.items():
            (self.runtime / name).write_bytes(data)
        # 预置非核心同步文件的相同副本：保持 inject-main.cjs / overlay.js / plugin-updater.cjs 等
        # 关键冷热文件进入 writes 队列逐文件走真实 Node 验收，同时省去 13 个无关工具文件每次重复
        # 拉起 Node 子进程（单次测试从 20 次子进程收敛至 7 次，契约覆盖完全等价）。
        core_changed = {"inject-main.cjs", "overlay.js", "plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs"}
        for name in self.installer.RUNTIME_FILES:
            if name not in core_changed:
                (self.runtime / name).write_bytes((self.plugin / name).read_bytes())
        self.write(self.runtime / "plugin-runtime.json", {
            "version": "1.0.0", "plugin_root": str(self.root / "old-installed"),
            "hashes": {name: hashlib.sha256((self.runtime / name).read_bytes()).hexdigest()
                       for name in self.installer.RUNTIME_FILES if (self.runtime / name).is_file()}})
        # Cache updater is deliberately not executable: it may be copied, never
        # required during migration, including rechecks after it replaces HEAD.
        (self.plugin / "plugin-updater.cjs").write_text(
            'throw new Error("new cache helper must not execute");', encoding="utf-8")

    def test_head_runtime_valid_release_pending_recovers_using_frozen_snapshot(self):
        self.use_head_runtime()
        with mock.patch.object(subprocess, "Popen", wraps=subprocess.Popen) as spawn:
            result = self.sync()
        self.assertIn("plugin-updater.cjs", result["changed"])
        self.assertEqual(result["preserved"], [])
        self.assertEqual((self.runtime / "plugin-updater.cjs").read_bytes(),
                         (self.plugin / "plugin-updater.cjs").read_bytes())
        self.assertTrue(json.loads((self.runtime / "plugin-update.json").read_text())["pendingSync"])
        commands = [call.args[0] for call in spawn.call_args_list]
        self.assertGreater(len(commands), len(result["changed"]))
        self.assertEqual(len({command[3] for command in commands}), 1,
                         "首末与每文件验收必须使用同一可信快照")
        self.assertTrue(all(command[1] == "-e" for command in commands))

    def test_head_runtime_valid_local_pending_recovers(self):
        self.use_head_runtime()
        self.source = {"source": "directory", "path": str(self.root / "marketplace")}
        self.write(self.storage / "known_marketplaces.json", {"marketplaces": [
            {"id": "zusage-marketplace", "source": self.source}]})
        self.pending["pendingRelease"] = None
        self.save_state()
        result = self.sync()
        self.assertEqual(result["preserved"], [])
        self.assertEqual((self.runtime / "overlay.js").read_bytes(),
                         (self.plugin / "overlay.js").read_bytes())

    def test_head_runtime_local_pending_pid_and_uncommitted_version_are_rejected(self):
        self.use_head_runtime()
        self.write(self.storage / "known_marketplaces.json", {"marketplaces": [
            {"id": "zusage-marketplace", "source": {"source": "directory", "path": str(self.root)}}]})
        self.pending["pendingRelease"] = None
        self.pending["pendingPid"] = os.getpid()
        self.save_state()
        self.assert_rejected()
        self.pending["pendingPid"] = 0
        self.pending["pendingVersion"] = self.version
        self.save_state()
        self.assert_rejected()

    def test_head_runtime_without_pending_can_upgrade(self):
        self.use_head_runtime()
        self.pending = {}
        self.save_state()
        self.assertEqual(self.sync()["preserved"], [])

    # ---------- 规划阶段目标摘要复用（WP6）：每个目标文件 read_bytes 恰一次 ----------
    def _all_identical_runtime(self):
        """运行目录写全 RUNTIME_FILES 同内容副本 + 与之匹配的 hash 记录：稳态同步。
        更新器三模块用真 HEAD 字节（node 验收子进程要从运行目录 require 它们，
        setUp 里的桩内容过不了验收）；插件侧同步为同一份，保证「全部同内容」。"""
        from tests.helpers.py_test_support import cached_head_bytes
        head = cached_head_bytes(ROOT, ("plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs"))
        hashes = {}
        for name in self.installer.RUNTIME_FILES:
            data = head[name] if name in head else (self.plugin / name).read_bytes()
            (self.plugin / name).write_bytes(data)
            (self.runtime / name).write_bytes(data)
            hashes[name] = hashlib.sha256(data).hexdigest()
        self.write(self.runtime / "plugin-runtime.json", {
            "version": self.version, "plugin_root": str(self.plugin), "hashes": hashes})

    def _count_runtime_reads(self):
        """包装 Path.read_bytes，返回 (调用包装器, 按目录分组计数)；with 结束后读计数。"""
        real_read = Path.read_bytes
        counts = {"runtime": 0, "plugin": 0, "other": 0}

        def counting(self_path):
            text = str(self_path)
            if text.startswith(str(self.runtime)):
                counts["runtime"] += 1
            elif text.startswith(str(self.plugin)):
                counts["plugin"] += 1
            else:
                counts["other"] += 1
            return real_read(self_path)

        return counting, counts

    def test_sync_planning_reads_each_target_once(self):
        """全部目标文件同内容（稳态）：规划阶段每目标恰读 1 次（原实现读 2 次）。
        源文件仍每文件恰读 1 次；无写入、无 preserved。runtime 侧另有验收器快照的
        固定开销：_sync_verifier 对 3 个验收器模块（updater/release/storage）读两遍
        （快照 + 防读取期篡改复检，与规划循环无关、不可省），每次 sync_runtime 计 6。"""
        verifier_reads = 2 * 3
        self.pending = {}
        self.save_state()
        self._all_identical_runtime()
        counting, counts = self._count_runtime_reads()
        with mock.patch.object(Path, "read_bytes", counting):
            self.sync()   # 首轮建立记录（record 比 previous 多结果字段，非稳态）
            self.sync()   # 稳态轮：规划读取减半的计量口径
        n = len(self.installer.RUNTIME_FILES)
        self.assertEqual(counts["runtime"], 2 * (verifier_reads + n),
                         "稳态同步对每个目标文件 read_bytes 恰一次（规划摘要复用）")
        self.assertEqual(counts["plugin"], 2 * n, "源文件保持每文件恰读一次")

    def test_sync_write_phase_keeps_independent_reverify(self):
        """有写入：规划 N 次 + 写入前对目标独立复验恰 1 次（删掉复验本用例变红）。
        写入内容与计划一致、手改保护（preserved）路径不受影响。verifier_reads 口径
        同上一个用例。"""
        verifier_reads = 2 * 3
        self.pending = {}
        self.save_state()
        self._all_identical_runtime()
        target = "resmon_tool.py"   # 非 cold_files：不牵动重启标记链
        (self.plugin / target).write_bytes(b"# changed payload for wp6\n")
        counting, counts = self._count_runtime_reads()
        with mock.patch.object(Path, "read_bytes", counting):
            result = self.sync()
        n = len(self.installer.RUNTIME_FILES)
        self.assertEqual(result["changed"], [target])
        self.assertEqual(result["preserved"], [])
        self.assertEqual((self.runtime / target).read_bytes(), b"# changed payload for wp6\n")
        self.assertEqual(counts["runtime"], verifier_reads + n + 1,
                         "规划 N 次 + 写入前对目标独立复验 1 次（复验不可省、不可提前）")
        self.assertEqual(counts["plugin"], n)

    def test_head_runtime_wrong_release_version_rejected_before_writes(self):
        self.use_head_runtime()
        self.record["version"] = "1.2.0"
        self.write(self.plugin / ".zcode-plugin" / "plugin.json", {
            "name": "zcode-token-usage-statusbar", "version": "1.2.0"})
        self.save_state()
        self.assert_rejected()

    def test_head_runtime_wrong_hash_and_live_pid_rejected_before_writes(self):
        self.use_head_runtime()
        digest = self.record["source"]["sha256"]
        self.record["source"]["sha256"] = "0" * 64
        self.save_state()
        self.assert_rejected()
        self.record["source"]["sha256"] = digest
        self.pending["pendingPid"] = os.getpid()
        self.save_state()
        self.assert_rejected()

    def test_head_runtime_ref_root_manifest_and_missing_contract_rejected(self):
        self.use_head_runtime()
        self.record["installPath"] = str(self.home)
        self.save_state()
        self.assert_rejected()
        self.record["installPath"] = str(self.plugin)
        self.write(self.plugin / ".zcode-plugin" / "plugin.json", {
            "name": "different-plugin", "version": self.version})
        self.save_state()
        self.assert_rejected()
        self.write(self.plugin / ".zcode-plugin" / "plugin.json", {
            "name": "zcode-token-usage-statusbar", "version": self.version})
        self.write(self.storage / "known_marketplaces.json", {"marketplaces": [
            {"id": "zusage-marketplace", "source": dict(self.source, ref="different")}]})
        self.assert_rejected()
        self.write(self.storage / "known_marketplaces.json", {"marketplaces": [
            {"id": "zusage-marketplace", "source": self.source}]})
        self.pending["pendingRelease"] = None
        self.save_state()
        self.assert_rejected()

    def test_head_runtime_uses_storage_override_and_rejects_corrupt_storage_config(self):
        self.use_head_runtime()
        override = self.root / "custom-storage"
        target = override / "cli" / "plugins"
        target.parent.mkdir(parents=True)
        shutil.move(str(self.storage), str(target))
        with mock.patch.dict(os.environ, {"ZCODE_STORAGE_DIR": str(override)}):
            self.assertEqual(self.sync()["preserved"], [])
        # Fresh HEAD snapshot; even an environment override cannot hide a broken
        # lower-priority config, per the old runtime storage contract.
        self.use_head_runtime()
        config = self.home / ".zcode" / "cli" / "config.json"
        config.write_text("{broken", encoding="utf-8")
        with mock.patch.dict(os.environ, {"ZCODE_STORAGE_DIR": str(override)}):
            self.assert_rejected()

    def test_head_snapshot_recheck_rejects_identity_change_between_files(self):
        self.use_head_runtime()
        write = self.installer._atomic_write
        def change_after_loader(dst, data, src=None):
            write(dst, data, src)
            if dst.name == "inject-main.cjs":
                self.record["source"]["sha256"] = "0" * 64
                self.save_state()
        with mock.patch.object(self.installer, "_atomic_write", side_effect=change_after_loader):
            with self.assertRaisesRegex(ValueError, "安装结果与选定 Release 不一致"):
                self.sync()
        self.assertFalse((self.runtime / "overlay.js").exists())
        self.assertTrue((self.runtime / "plugin-runtime-pending.json").exists())

    def test_first_bootstrap_without_runtime_or_pending_retains_cache_verifier(self):
        for name in ("plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs"):
            (self.runtime / name).unlink()
            shutil.copy2(ROOT / name, self.plugin / name)
        self.pending = {}
        self.save_state()
        self.assertEqual(self.sync()["preserved"], [])

    def test_identity_drift_between_verifies_names_changed_field(self):
        # 只改 node 校验放行、仅改变 identity 内容的字段：pendingPid 指向 macOS pid_max
        # 之外必死的进程，node 的活性检查放行，Python 侧 recheck 比对捕获漂移并报出字段。
        self.use_head_runtime()
        state_file = self.runtime / "plugin-update.json"
        write = self.installer._atomic_write
        def bump_pid_after_loader(dst, data, src=None):
            write(dst, data, src)
            if dst.name == "inject-main.cjs":
                payload = json.loads(state_file.read_text(encoding="utf-8"))
                payload["pendingPid"] = 987654321
                state_file.write_text(json.dumps(payload), encoding="utf-8")
        with mock.patch.object(self.installer, "_atomic_write", side_effect=bump_pid_after_loader):
            with self.assertRaisesRegex(ValueError,
                    "安装身份发生变化.*pending\\.pendingPid: 0 → 987654321"):
                self.sync()
        self.assertFalse((self.runtime / "overlay.js").exists())

    def _catalog_pending(self):
        """把持久化意图换成清单兜底形状（catalogSha256 标记，archive.size 为 null）。"""
        repo = self.source["repo"]
        base = "https://github.com/" + repo + "/releases/download/v1.1.0/"
        sha = hashlib.sha256(b"release zip").hexdigest()
        intent = {"flavor": "github", "version": "1.1.0", "tag": "v1.1.0", "repository": repo,
                  "catalogSha256": sha,
                  "archive": {"name": "zcode-token-usage-statusbar-v1.1.0.zip", "size": None,
                              "browser_download_url": base + "zcode-token-usage-statusbar-v1.1.0.zip"},
                  "manifest": {"name": "release-manifest.json", "browser_download_url": base + "release-manifest.json"},
                  "url": "https://github.com/" + repo + "/releases/tag/v1.1.0"}
        manifest = json.loads(json.dumps(self.pending["pendingRelease"]["manifest"]))
        self.pending = {"pendingSync": True, "pendingVersion": "1.0.0", "pendingPid": 0,
                        "pendingRelease": {"release": intent, "manifest": manifest,
                            "channel": {"kind": "release", "repository": repo, "source": self.source.copy()}}}
        self.save_state()

    def test_migrate_fallback_without_runtime_verifier_enforces_catalog_intent(self):
        # 运行目录 updater 过旧（无 verifyRuntimeSync 导出）时验收走内嵌 migrate 回退：
        # 新版 release 模块下清单兜底意图必须按专用形状门放行，与 verifyRuntimeSync 同构。
        self.use_head_runtime()
        self._catalog_pending()
        (self.runtime / "plugin-updater.cjs").write_text(
            "module.exports = { compareVersions: (a, b) => {"
            " const pa = a.split('.').map(Number), pb = b.split('.').map(Number);"
            " for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1; }"
            " return 0; } };\n", encoding="utf-8")
        with self.installer._sync_verifier(self.runtime, None) as verify:
            self.assertIsNone(verify())   # 锚定：意图与安装记录通过兜底形状门
            self.assertIsNone(verify())   # 复核：再次验收与锚一致，不因 catalogSha256 形状误拒

    def _stale_updater(self):
        # 旧版 updater：无 verifyRuntimeSync 导出，验收走内嵌 migrate 冻结适配器。
        (self.runtime / "plugin-updater.cjs").write_text(
            "module.exports = { compareVersions: (a, b) => {"
            " const pa = a.split('.').map(Number), pb = b.split('.').map(Number);"
            " for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1; }"
            " return 0; } };\n", encoding="utf-8")

    def test_migrate_fallback_is_frozen_for_git_source_on_stale_release_module(self):
        # 冻结适配器服务的正是旧运行目录：旧 release 模块不导出较新的 gitcodeRepository 等函数
        # （githubRepository 自首个提交起就导出；下面的桩只导出适配器自身依赖的三个函数，是「适配器依赖面」契约）。
        # git 形态的 GitHub 来源 + 合法旧意图必须照旧放行，不得因适配器调用新导出而 TypeError。
        self.use_head_runtime()
        self._stale_updater()
        self.source = {"source": "git", "url": "https://github.com/ByteRax/zcode-token-usage-statusbar.git",
                       "ref": "plugin-releases"}
        self.write(self.storage / "known_marketplaces.json", {"marketplaces": [
            {"id": "zusage-marketplace", "source": self.source}]})
        self.pending["pendingRelease"]["channel"]["source"] = self.source.copy()
        self.save_state()
        (self.runtime / "plugin-release.cjs").write_text(
            "const fs = require('fs'), path = require('path');"
            " module.exports = {"
            " readChannel: (home, root) => {"
            "  const data = JSON.parse(fs.readFileSync(path.join(root, 'known_marketplaces.json'), 'utf8'));"
            "  return { kind: 'release', repository: 'ByteRax/zcode-token-usage-statusbar',"
            "   marketplace: data.marketplaces.find((m) => m.id === 'zusage-marketplace') };"
            " },"
            " validateRelease: (row, repo) => ({ version: row.tag_name.slice(1) }),"
            " validateManifest: () => {} };\n", encoding="utf-8")
        with self.installer._sync_verifier(self.runtime, None) as verify:
            self.assertIsNone(verify())
            self.assertIsNone(verify())

    def test_migrate_fallback_reports_missing_channel_as_invalid_intent(self):
        # 缺 channel 的意图必须得到干净的「意图无效」，而不是读 undefined 属性的 TypeError。
        self.use_head_runtime()
        self._stale_updater()
        del self.pending["pendingRelease"]["channel"]
        self.save_state()
        with self.installer._sync_verifier(self.runtime, None) as verify:
            with self.assertRaisesRegex(ValueError, "Release 更新意图无效"):
                verify()

    def test_migrate_fallback_rejects_catalog_intent_on_stale_release_module(self):
        # release 模块同样过旧（无 validateGithubCatalogRelease 导出）时按旧规则拒绝：
        # archive.size 为 null 的兜底意图过不了合成 API 行校验，保持 fail-closed。
        self.use_head_runtime()
        self._catalog_pending()
        (self.runtime / "plugin-updater.cjs").write_text(
            "module.exports = { compareVersions: (a, b) => {"
            " const pa = a.split('.').map(Number), pb = b.split('.').map(Number);"
            " for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1; }"
            " return 0; } };\n", encoding="utf-8")
        # 旧版 readChannel 仍须供身份构建；只缺 validateGithubCatalogRelease 导出。
        (self.runtime / "plugin-release.cjs").write_text(
            "const fs = require('fs'), path = require('path');"
            " module.exports = {"
            " readChannel: (home, root) => {"
            "  const data = JSON.parse(fs.readFileSync(path.join(root, 'known_marketplaces.json'), 'utf8'));"
            "  return { kind: 'release', repository: 'ByteRax/zcode-token-usage-statusbar',"
            "   marketplace: data.marketplaces.find((m) => m.id === 'zusage-marketplace') };"
            " },"
            " validateRelease: () => null, validateManifest: () => {} };\n", encoding="utf-8")
        with self.installer._sync_verifier(self.runtime, None) as verify:
            with self.assertRaisesRegex(ValueError, "Release 更新意图无效"):
                verify()


class IdentityDiffTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("sync_guard_diff_installer", PLUGIN / "overlay_install.py")
        cls.installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.installer)

    def test_equal_identities_yield_empty_diff(self):
        identity = {"record": {"version": "1.1.0"}, "channel": None, "pending": {"pendingSync": True}}
        self.assertEqual(self.installer._identity_diff(identity, json.loads(json.dumps(identity))), "")

    def test_diff_pins_changed_added_and_removed_paths(self):
        diff = self.installer._identity_diff
        self.assertEqual(diff({"record": {"version": "1.1.0"}}, {"record": {"version": "1.2.0"}}),
                         'record.version: "1.1.0" → "1.2.0"')
        self.assertIn('record: null → {"version"', diff({"record": None}, {"record": {"version": "1.2.0"}}))
        self.assertIn("channel: " , diff({"channel": {"kind": "release"}}, {}))
        self.assertIn("(无)", diff({}, {"channel": {"kind": "release"}}))

    def test_diff_truncates_long_values_and_caps_entries(self):
        diff = self.installer._identity_diff
        long_value = "x" * 200
        text = diff({"pending": {"pendingVersion": long_value}}, {"pending": {"pendingVersion": "y"}})
        self.assertIn("...", text)
        self.assertLess(len(text), 200)
        before = {f"k{i}": str(i) for i in range(12)}
        after = {f"k{i}": str(i) + "-new" for i in range(12)}
        summary = diff(before, after)
        self.assertTrue(summary.startswith("k0: "))
        self.assertEqual(summary.count(" → "), 8)
        self.assertIn("共 12 处差异", summary)


class RunVerifierTests(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("run_verifier_installer", PLUGIN / "overlay_install.py")
        self.installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.installer)
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def test_output_is_decoded_as_utf8_regardless_of_locale(self):
        # Node 恒写 UTF-8；按系统区域编码（中文 Windows 为 GBK）解码会把中文路径解错。
        # 放进强制非 UTF-8 区域编码的解释器里调用，任何平台都能拦下“按区域编码解码”的实现；
        # 参数一律用 ASCII 转义，避免命令行本身受区域编码影响。
        script = f"import sys; sys.stdout.buffer.write({ascii('中文路径')}.encode('utf-8'))"
        probe = ("import importlib.util, sys\n"
                 "spec = importlib.util.spec_from_file_location('probe', sys.argv[1])\n"
                 "module = importlib.util.module_from_spec(spec)\n"
                 "spec.loader.exec_module(module)\n"
                 f"result = module._run_verifier([sys.executable, '-c', {script!r}], None)\n"
                 "sys.stdout.buffer.write(result.stdout.encode('utf-8'))\n")
        env = dict(os.environ, LC_ALL="C", PYTHONUTF8="0", PYTHONCOERCECLOCALE="0")
        out = subprocess.run([sys.executable, "-c", probe, str(PLUGIN / "overlay_install.py")],
                             capture_output=True, env=env, timeout=60)
        self.assertEqual(out.stdout.decode("utf-8"), "中文路径", out.stderr.decode("utf-8", "replace"))

    def test_timeout_ends_process_tree_instead_of_waiting_for_inherited_pipes(self):
        # 子进程派生的孙进程继承了输出管道：subprocess.run 超时只杀直接子进程，Windows 上还会
        # 一直等到孙进程退出才返回。须有界返回，并连同孙进程一起结束。
        marker = self.root / "grandchild.pid"
        self.addCleanup(lambda: marker.exists() and kill_quietly(int(marker.read_text())))
        script = ("import subprocess, sys, time\n"
                  "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'],"
                  " stdout=sys.stdout, stderr=sys.stderr)\n"
                  f"open({str(marker)!r}, 'w').write(str(child.pid))\n"
                  "time.sleep(30)\n")
        started = time.monotonic()
        with mock.patch.object(self.installer, "VERIFY_TIMEOUT", 0.5), \
                self.assertRaises(subprocess.TimeoutExpired):
            self.installer._run_verifier([sys.executable, "-c", script], dict(os.environ))
        self.assertLess(time.monotonic() - started, 15)
        self.assertTrue(marker.exists(), "孙进程须在超时前已派生，否则没测到继承管道的情形")
        grandchild = int(marker.read_text())
        for _ in range(50):
            if not alive(grandchild):
                break
            time.sleep(0.1)
        self.assertFalse(alive(grandchild), "超时须连同继承管道的孙进程一起结束")


def alive(pid):
    if os.name == "nt":   # Windows 的 os.kill(pid, 0) 会直接结束进程，不能用来探测
        rows = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
                              capture_output=True).stdout
        return f'"{pid}"'.encode() in rows
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def kill_quietly(pid):
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        pass


if __name__ == "__main__":
    unittest.main()
