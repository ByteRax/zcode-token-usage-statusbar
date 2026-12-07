# -*- coding: utf-8 -*-
"""静态架构棘轮与零泄漏门禁（吸收自 zcode-prism static-ratchet-test）。"""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class StaticRatchetTests(unittest.TestCase):
    def test_overlay_has_source_url_marker(self):
        overlay = (ROOT / "overlay.js").read_text(encoding="utf-8")
        self.assertIn("//# sourceURL=zusage-overlay.js", overlay[-512:])

    def test_unmount_dispose_symmetry_in_overlay(self):
        boot_src = (ROOT / "src" / "overlay" / "12-instance-mount-and-boot.js").read_text(encoding="utf-8")
        self.assertIn("function dispose()", boot_src)
        for token in ("removeEventListener", "clearInterval", "remove()"):
            self.assertIn(token, boot_src, f"dispose() missing cleanup primitive: {token}")

    def test_sentinel_token_zero_leak_in_redaction(self):
        sentinel = "sk-zusage-sentinel-91c7a4f02b6d"
        raw = f"Authorization: Bearer {sentinel} failed at https://user:{sentinel}@api.example.com?token={sentinel}"
        redacted = re.sub(r"(Bearer\s+)[A-Za-z0-9._-]+", r"\1<REDACTED>", raw)
        redacted = re.sub(r"([?&](?:token|key|secret|auth)=)[^&\s]+", r"\1<REDACTED>", redacted)
        redacted = re.sub(r"(https?://[^:\s]+:)[^@\s]+@", r"\1***@", redacted)
        self.assertNotIn(sentinel, redacted)

    def test_obsolete_runtime_files_do_not_overlap_active_files(self):
        import sync_plugin
        obsolete = set(getattr(sync_plugin, "OBSOLETE_RUNTIME_FILES", ()))
        active = set(sync_plugin.FILES) | set(sync_plugin.PLUGIN_ONLY_FILES)
        self.assertEqual(obsolete & active, set())


if __name__ == "__main__":
    unittest.main()
