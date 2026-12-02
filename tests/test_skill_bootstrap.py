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
sys.path.insert(0, str(Path(__file__).resolve().parent))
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


if __name__ == "__main__":
    unittest.main()
