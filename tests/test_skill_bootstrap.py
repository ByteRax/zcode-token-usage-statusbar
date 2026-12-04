# -*- coding: utf-8 -*-
"""skill/bootstrap/skill-bootstrap.py 的隔离回归（对照开发包 8 场景并加固）。

全程只写 runtime_lock.bounded_tempdir 给出的临时根；不碰真实 ~/.zcode/skills，
不联网，不 spawn。bootstrap 以独立文件加载，路径显式传入。
"""
import hashlib
import io
import json
import os
import sys
import unittest
import zipfile
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

boot = load_module("skill_bootstrap", ROOT / "skill" / "bootstrap" / "skill-bootstrap.py")
runtime_lock = load_module("runtime_lock_for_skill_test", ROOT / "runtime_lock.py")

GOOD_SKILL = b"---\nname: zcode-statusbar-install\n---\nbody\n"


def release_bytes(version):
    return json.dumps({"schemaVersion": 1, "name": "zcode-statusbar-install",
                       "version": version,
                       "repository": "ByteRax/zcode-token-usage-statusbar"}).encode()


def good_entries(version="1.0.1", skill=GOOD_SKILL):
    return {"SKILL.md": skill, "references/release.json": release_bytes(version),
            "references/install.md": b"install", "references/maintenance.md": b"maintain",
            "agents/openai.yaml": b"interface: {}"}


def zip_bytes(entries, extra=()):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, data in entries.items():
            archive.writestr("zcode-statusbar-install/" + name, data)
        for name in extra:
            archive.writestr(name, b"bad")
    return buffer.getvalue()


def digest(payload):
    return hashlib.sha256(payload).hexdigest()


class SkillBootstrapTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.stack = ExitStack()
        cls.base = Path(cls.stack.enter_context(
            runtime_lock.bounded_tempdir("zusage-skill-bootstrap-test-")))

    @classmethod
    def tearDownClass(cls):
        cls.stack.close()

    def setUp(self):
        self.env = patch.dict(os.environ, {"HOME": str(self.base), "USERPROFILE": str(self.base)})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.good = zip_bytes(good_entries())
        self.newer = zip_bytes(good_entries("1.0.2"))
        self.same_version_other_bytes = zip_bytes(
            {**good_entries("1.0.2"), "SKILL.md": GOOD_SKILL + b"changed\n"})
        self.fixtures = {}
        for name, payload in (("good.zip", self.good), ("newer.zip", self.newer),
                              ("same.zip", self.same_version_other_bytes),
                              ("evil.zip", zip_bytes(good_entries(), extra=("../outside",))),
                              ("extra.zip", zip_bytes(good_entries(),
                                                      extra=("zcode-statusbar-install/extra.txt",)))):
            path = self.base / ("archive-" + os.urandom(4).hex() + "-" + name)
            path.write_bytes(payload)
            self.fixtures[name] = (path, digest(payload))

    def fresh_root(self):
        root = self.base / ("skills-" + os.urandom(4).hex())
        root.mkdir(parents=True)
        return root

    def absent_root(self):
        # 断言「未写入」用：给出未创建的路径，由 bootstrap 自己决定是否 mkdir。
        return self.base / ("skills-" + os.urandom(4).hex())

    def install(self, name, root, **kwargs):
        path, sha = self.fixtures[name]
        return boot.install(path, sha, root, **kwargs)

    def test_1_validate_only_writes_nothing(self):
        root = self.absent_root()
        result = self.install("good.zip", root, apply=False)
        self.assertTrue(result["validated"])
        self.assertEqual(result["version"], "1.0.1")
        self.assertFalse(result["applied"])
        self.assertFalse(root.exists())

    def test_2_wrong_digest_rejected_and_scoped(self):
        root = self.absent_root()
        path, _ = self.fixtures["good.zip"]
        with self.assertRaises(ValueError):
            boot.install(path, "0" * 64, root, apply=True)
        self.assertFalse((root / "zcode-statusbar-install").exists())

    def test_3_install_idempotent_and_unrelated_untouched(self):
        root = self.fresh_root()
        other = root / "other"
        other.mkdir()
        (other / "SKILL.md").write_bytes(b"untouched")
        first = self.install("good.zip", root, apply=True)
        self.assertEqual(first["status"], "installed")
        second = self.install("good.zip", root, apply=True)
        self.assertEqual(second["status"], "already-current")
        self.assertEqual((other / "SKILL.md").read_bytes(), b"untouched")

    def test_4_update_requires_flag_then_upgrade_and_no_downgrade_or_same_version(self):
        root = self.fresh_root()
        self.install("good.zip", root, apply=True)
        with self.assertRaises(ValueError):  # 内容有变化的新版本必须显式 --update
            self.install("newer.zip", root, apply=True)
        upgraded = self.install("newer.zip", root, apply=True, update=True)
        self.assertEqual(upgraded["status"], "installed")
        self.assertTrue(upgraded["backup"] and Path(upgraded["backup"]).exists())
        with self.assertRaises(ValueError):  # 降级拒绝
            self.install("good.zip", root, apply=True, update=True)
        with self.assertRaises(ValueError):  # 同版本不同内容：不自动覆盖
            self.install("same.zip", root, apply=True, update=True)

    def test_5_stage_replace_failure_rolls_back(self):
        root = self.fresh_root()
        self.install("good.zip", root, apply=True)
        original = os.replace

        def broken(src, dst):
            if "-stage-" in str(src):
                raise OSError("injected")
            return original(src, dst)

        with patch.object(boot.os, "replace", side_effect=broken):
            with self.assertRaises(OSError):
                self.install("newer.zip", root, apply=True, update=True)
        installed = (root / "zcode-statusbar-install" / "references" / "release.json").read_bytes()
        self.assertIn(b"1.0.1", installed)  # 旧树完整回滚
        ok = self.install("newer.zip", root, apply=True, update=True)
        self.assertEqual(ok["status"], "installed")
        self.assertFalse(list(root.glob(".zcode-statusbar-install.lock")))

    def test_6_traversal_entry_rejected(self):
        root = self.absent_root()
        path, sha = self.fixtures["evil.zip"]
        with self.assertRaises(ValueError):
            boot.validate(path, sha)
        self.assertFalse((self.base / "outside").exists())
        self.assertFalse((root / "zcode-statusbar-install").exists())

    def test_7_extra_entry_rejected(self):
        root = self.absent_root()
        with self.assertRaises(ValueError):  # 白名单外条目
            self.install("extra.zip", root, apply=True)
        self.assertFalse((root / "zcode-statusbar-install").exists())

    def test_8_symlink_root_and_unmanaged_tree_rejected(self):
        root = self.fresh_root()
        link = self.base / ("link-" + os.urandom(4).hex())
        try:
            link.symlink_to(root, target_is_directory=True)
            with self.assertRaises(ValueError):
                self.install("good.zip", link, apply=True)
        except (OSError, NotImplementedError):
            self.skipTest("symlink not available")
        real = self.fresh_root()
        dest = real / "zcode-statusbar-install"
        dest.mkdir()
        (dest / "SKILL.md").write_bytes(b"foreign skill with same name")
        with self.assertRaises(ValueError):  # 集合不含 REQUIRED → Unmanaged
            self.install("good.zip", real, apply=True)
        self.assertEqual((dest / "SKILL.md").read_bytes(), b"foreign skill with same name")

    def test_9_corrupt_or_non_semver_installed_release_rejected_cleanly(self):
        # ATK-1: 损坏 JSON、非 UTF-8 或非语义化版本必须给出规范提示并清理锁。
        for bad_payload in (
            b"{corrupt",
            b"\xff\xfe",
            json.dumps({"schemaVersion": 1, "name": "zcode-statusbar-install",
                        "version": "not-semver",
                        "repository": "ByteRax/zcode-token-usage-statusbar"}).encode(),
            json.dumps({"schemaVersion": 1, "name": "zcode-statusbar-install",
                        "repository": "ByteRax/zcode-token-usage-statusbar"}).encode(),
        ):
            root = self.fresh_root()
            self.install("good.zip", root, apply=True)
            (root / "zcode-statusbar-install" / "references" / "release.json").write_bytes(bad_payload)
            with self.assertRaisesRegex(ValueError, "Unmanaged existing skill; manual review required"):
                self.install("newer.zip", root, apply=True, update=True)
            self.assertFalse((root / ".zcode-statusbar-install.lock").exists())

    def test_10_ancestor_symlink_rejected(self):
        # ATK-2a: 祖父级及更深祖先链上的符号链接必须拒绝，且不得向链接目标写任何目录。
        target = self.fresh_root()
        link = self.base / ("gp-link-" + os.urandom(4).hex())
        try:
            link.symlink_to(target, target_is_directory=True)
        except (OSError, NotImplementedError):
            self.skipTest("symlink not available")
        for nested in (link / "mid" / "skills", link / "a" / "b" / "skills"):
            with self.assertRaisesRegex(ValueError, "Skill directory symlink is not allowed"):
                self.install("good.zip", nested, apply=True)
        self.assertEqual(list(target.iterdir()), [])

    def test_11_extra_empty_dir_in_installed_tree_rejected(self):
        # ATK-2b: 已装目录内混入多余空目录时，同内容重装与升级均应按未托管拒绝。
        for rel_dir in ("stray_empty_dir", "agents/extra_empty"):
            root = self.fresh_root()
            self.install("good.zip", root, apply=True)
            (root / "zcode-statusbar-install" / rel_dir).mkdir()
            with self.assertRaisesRegex(ValueError, "Unmanaged existing skill; manual review required"):
                self.install("good.zip", root, apply=True)
            self.assertFalse((root / ".zcode-statusbar-install.lock").exists())
            with self.assertRaisesRegex(ValueError, "Unmanaged existing skill; manual review required"):
                self.install("newer.zip", root, apply=True, update=True)
            self.assertFalse((root / ".zcode-statusbar-install.lock").exists())
            self.assertIn(b"1.0.1", (root / "zcode-statusbar-install" / "references" / "release.json").read_bytes())

    def test_12_double_failure_rollback_includes_backup_path(self):
        # ATK-5: stage 替换与回滚双失败时，异常消息必须包含保留的备份目录路径，并清理 stage 与锁。
        root = self.fresh_root()
        self.install("good.zip", root, apply=True)
        original = os.replace
        calls = []

        def double_broken(src, dst):
            calls.append((str(src), str(dst)))
            if len(calls) >= 2:
                raise OSError("simulated AV lock")
            return original(src, dst)

        with patch.object(boot.os, "replace", side_effect=double_broken):
            with self.assertRaises(OSError) as ctx:
                self.install("newer.zip", root, apply=True, update=True)
        backups = list(root.glob(".zcode-statusbar-install-backup-*"))
        self.assertEqual(len(backups), 1)
        # bootstrap 对 root 做过 resolve()（8.3 短名/大小写归一化，见 skill-bootstrap.py 的
        # symlink 防护），异常消息里是归一化后的长形式；测试侧用同一 resolve 对齐，
        # 不依赖环境 TEMP 的 8.3/长名写法（Bash 工具 TEMP 是 TANRAN~1 短写法，曾致红）。
        self.assertIn(str(backups[0].resolve()), str(ctx.exception))
        self.assertIn(b"1.0.1", (backups[0] / "references" / "release.json").read_bytes())
        self.assertFalse(list(root.glob(".zcode-statusbar-install-stage-*")))
        self.assertFalse((root / ".zcode-statusbar-install.lock").exists())

    def test_13_stale_lock_fails_with_actionable_path(self):
        # ATK-5b: 上次被硬杀留下的锁必须以可行动诊断退出并点名词路径（不自动删除）。
        root = self.fresh_root()
        lock = root / ".zcode-statusbar-install.lock"
        lock.write_text("{}", encoding="utf-8")
        with self.assertRaises(SystemExit) as ctx:
            self.install("good.zip", root, apply=True)
        self.assertIn(str(lock.resolve()), str(ctx.exception))
        self.assertTrue(lock.exists())


if __name__ == "__main__":
    unittest.main()
