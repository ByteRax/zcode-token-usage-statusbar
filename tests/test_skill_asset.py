# -*- coding: utf-8 -*-
"""scripts/build_skill_asset.py 的构建契约与 bootstrap 白名单同源锁。

产物只写进 runtime_lock.bounded_tempdir 的临时目录（--out-dir），不碰仓库 dist/；
不联网、不 spawn、不碰真实 ~/.zcode。
"""
import hashlib
import json
import os
import shutil
import sys
import unittest
from contextlib import ExitStack
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from tests.helpers.py_test_support import load_module  # noqa: E402

builder = load_module("build_skill_asset", ROOT / "scripts" / "build_skill_asset.py")
boot = load_module("skill_bootstrap_for_asset_test", ROOT / "skill" / "bootstrap" / "skill-bootstrap.py")
runtime_lock = load_module("runtime_lock_for_asset_test", ROOT / "runtime_lock.py")


class SkillAssetTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.stack = ExitStack()
        cls.base = Path(cls.stack.enter_context(
            runtime_lock.bounded_tempdir("zusage-skill-asset-test-")))

    @classmethod
    def tearDownClass(cls):
        cls.stack.close()

    def setUp(self):
        self.out = self.base / ("out-" + os.urandom(4).hex())
        self.out.mkdir(parents=True)

    def test_whitelist_matches_bootstrap(self):
        # 单一事实源的另一半：构建器与安装器的条目集合必须逐字一致，漏改任一侧即红。
        self.assertEqual(set(builder.ALLOWED), boot.ALLOWED)
        self.assertEqual(set(builder.ALLOWED), boot.REQUIRED)

    def test_collect_returns_whitelist_only(self):
        entries = builder.collect()
        self.assertEqual(set(entries), set(builder.ALLOWED))
        for rel, data in entries.items():
            self.assertTrue(data, "empty skill entry: " + rel)
        self.assertTrue(entries["SKILL.md"].startswith(b"---\nname: zcode-statusbar-install\n"))

    def test_collect_rejects_unexpected_files(self):
        copy = self.base / ("src-copy-" + os.urandom(4).hex())
        shutil.copytree(builder.SRC, copy)
        (copy / "stray.txt").write_bytes(b"nope")
        with self.assertRaises(SystemExit):
            builder.collect(copy)

    def test_build_is_deterministic_and_manifest_is_accurate(self):
        entries = builder.collect()
        first = builder.build_zip(entries)
        second = builder.build_zip(entries)
        self.assertEqual(first, second)  # 固定时间戳 → 逐字节可复现（--check 的基础）
        manifest = builder.build_manifest(first, entries, builder.BOOTSTRAP.read_bytes())
        self.assertEqual(manifest["status"], "pending-release")
        self.assertIsNone(manifest["tag"])
        self.assertEqual(manifest["schemaVersion"], 1)
        self.assertEqual(manifest["repository"], builder.REPOSITORY)
        self.assertEqual(manifest["assets"]["skill"]["sha256"], hashlib.sha256(first).hexdigest())
        self.assertEqual(manifest["assets"]["skill"]["bytes"], len(first))
        bootstrap_sha = hashlib.sha256(builder.BOOTSTRAP.read_bytes()).hexdigest()
        self.assertEqual(manifest["assets"]["bootstrap"]["sha256"], bootstrap_sha)
        self.assertEqual({row["path"] for row in manifest["entries"]}, set(builder.ALLOWED))
        release = json.loads(entries["references/release.json"].decode("utf-8"))
        self.assertEqual(manifest["skillVersion"], release["version"])

    def test_bootstrap_accepts_built_archive_and_dry_runs(self):
        entries = builder.collect()
        payload = builder.build_zip(entries)
        manifest = builder.build_manifest(payload, entries, builder.BOOTSTRAP.read_bytes())
        archive = self.base / "built.zip"
        archive.write_bytes(payload)
        data, meta = boot.validate(archive, manifest["assets"]["skill"]["sha256"])
        self.assertEqual(set(data), set(builder.ALLOWED))
        self.assertEqual(meta["version"], manifest["skillVersion"])
        result = boot.install(archive, manifest["assets"]["skill"]["sha256"],
                              self.base / "skills", apply=False)
        self.assertTrue(result["validated"])
        self.assertFalse(result["applied"])
        self.assertFalse((self.base / "skills").exists())

    def test_cli_build_then_check_and_detect_drift(self):
        self.assertEqual(builder.main(["--out-dir", str(self.out)]), 0)
        self.assertEqual(builder.main(["--check", "--out-dir", str(self.out)]), 0)
        zip_path = self.out / builder.ZIP_NAME
        original = zip_path.read_bytes()
        zip_path.write_bytes(original + b"tampered")
        self.assertEqual(builder.main(["--check", "--out-dir", str(self.out)]), 1)
        zip_path.write_bytes(original)
        self.assertEqual(builder.main(["--check", "--out-dir", str(self.out)]), 0)
        (self.out / builder.MANIFEST_NAME).unlink()
        self.assertEqual(builder.main(["--check", "--out-dir", str(self.out)]), 1)

    def test_cli_build_writes_expected_files(self):
        self.assertEqual(builder.main(["--out-dir", str(self.out)]), 0)
        zip_path = self.out / builder.ZIP_NAME
        manifest_path = self.out / builder.MANIFEST_NAME
        self.assertTrue(zip_path.is_file() and manifest_path.is_file())
        summary = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(summary["assets"]["skill"]["bytes"], zip_path.stat().st_size)
        self.assertEqual(summary["status"], "pending-release")


if __name__ == "__main__":
    unittest.main()
