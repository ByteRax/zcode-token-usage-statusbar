#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Theme FX Runtime 构建器契约（Theme Engine 2.0 G1）。

R02/T005/T006：产物头部必须内嵌 PixiJS 与 SnowTale 的 MIT 许可文本；
R16/T009：--check 与默认构建离线只读——vendored IIFE 缺失即显式失败，不得隐式 npx、不得写文件；
T010：vendored 产物被篡改（SHA-256 与 SHA256SUMS 钉值不符）必须拒绝构建。
"""
import importlib.util
import io
import re
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]


def _load_builder():
    spec = importlib.util.spec_from_file_location(
        "build_theme_engine_test", ROOT / "scripts" / "build_theme_engine.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestThemeEngineBuilder(unittest.TestCase):
    def test_artifact_embeds_deterministic_build_stamp(self):
        # 2.1 R05：__build 构建戳——同源确定性（同源同戳），引擎热换的版本比对锚点。
        artifact = (ROOT / "theme-engine.js").read_text(encoding="utf-8")
        match = re.search(r'window\.RaxThemeEngine = \{ __build: "([0-9a-f]{16})"', artifact)
        self.assertIsNotNone(match, "产物导出对象携带 __build 16 hex 戳")
        mod = _load_builder()
        expected, _count = mod.assemble_bytes()
        self.assertIn(match.group(1), expected.decode("utf-8"), "戳与现建一致（产物未过期）")
        self.assertEqual(mod.assemble_bytes()[0], expected, "同源两次现建逐字节相同（确定性）")

    def test_artifact_embeds_third_party_licenses(self):
        # T005/T006：实际分发产物内可读到 PixiJS 与 SnowTale 的版权与 MIT 文本。
        artifact = (ROOT / "theme-engine.js").read_text(encoding="utf-8")
        self.assertIn("Copyright (c) 2013-2023 Mathew Groves, Chad Engler", artifact)
        self.assertIn("Permission is hereby granted", artifact)
        self.assertIn("zeyu-snowtale/SnowTale @ 55524ebb2b6dee7c82551109753477957b56e139", artifact)
        self.assertIn("Copyright (c) 2026 Shi Yike", artifact)
        # 头部在 IIFE 之前，仍是注释形态
        self.assertTrue(artifact.startswith("/* RaxBox Theme FX Runtime"))

    def test_check_is_offline_and_fails_explicitly_on_missing_iife(self):
        # T009/R16：IIFE 缺失时 --check 显式失败；不调用 npx、不写 vendor、不产临时文件。
        mod = _load_builder()
        missing = mod.VENDOR / "__absent__.iife.js"
        with mock.patch.object(mod, "PIXI_IIFE", missing), \
                mock.patch.object(mod.shutil, "which",
                                  side_effect=AssertionError("offline build must not look for npx")), \
                mock.patch.object(mod.subprocess, "run",
                                  side_effect=AssertionError("offline build must not spawn")):
            vendor_before = sorted(p.name for p in mod.VENDOR.iterdir())
            err = io.StringIO()
            with redirect_stdout(err):
                code = mod.main(["--check"], root=ROOT)
            self.assertEqual(code, 1)
            vendor_after = sorted(p.name for p in mod.VENDOR.iterdir())
            self.assertEqual(vendor_before, vendor_after, "vendor 目录不得被写")

    def test_check_rejects_tampered_vendor(self):
        # T010：pixi.min.mjs 被替换时 SHA-256 校验必须拒绝，且不写目标产物。
        mod = _load_builder()
        real_bytes = mod.PIXI_MJS.read_bytes()
        out = io.StringIO()
        with mock.patch.object(Path, "read_bytes", autospec=True) as fake_read:
            original = Path.read_bytes

            def tamper(self_path):
                if self_path == mod.PIXI_MJS:
                    return real_bytes + b"\n/* tampered */"
                return original(self_path)

            fake_read.side_effect = tamper
            with mock.patch("sys.stderr", out), redirect_stdout(out):
                code = mod.main(["--check"], root=ROOT)
        self.assertEqual(code, 1)
        self.assertIn("SHA-256", out.getvalue())

    def test_rebuild_flag_is_explicit_and_mutually_exclusive_with_check(self):
        # --rebuild-pixi-iife 是显式授权通道；与 --check 互斥；未知参数仍报错。
        mod = _load_builder()
        err = io.StringIO()
        with redirect_stdout(err):
            self.assertEqual(mod.main(["--check", "--rebuild-pixi-iife"], root=ROOT), 2)
            self.assertEqual(mod.main(["--wat"], root=ROOT), 2)


if __name__ == "__main__":
    unittest.main()

    def test_index_entry_crlf_and_root_strays_are_rejected(self):
        # 2.1 A07-04/A07-05：入口文件与分片同门槛（CRLF 拒绝）；根层杂散 .js 防静默丢片。
        mod = _load_builder()
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "theme-engine.js").write_bytes(b"")
            engine = root / "src" / "theme-engine"
            shutil.copytree(ROOT / "src" / "theme-engine", engine)
            entry = engine / "index.js"
            original = entry.read_bytes()
            entry.write_bytes(original.replace(b"\n", b"\r\n"))
            with self.assertRaisesRegex(ValueError, "CRLF"):
                mod.assemble_bytes(root)
            entry.write_bytes(original)
            (engine / "stray-helper.js").write_bytes("// misplaced module\n".encode("utf-8"))
            with self.assertRaisesRegex(ValueError, "杂散"):
                mod.assemble_bytes(root)
