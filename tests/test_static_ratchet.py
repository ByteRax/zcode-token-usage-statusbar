# -*- coding: utf-8 -*-
"""静态架构棘轮与零泄漏门禁（吸收自 zcode-prism static-ratchet-test）。"""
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

    def test_perf_diag_summary_never_interpolates_environment(self):
        """脱敏摘要门禁落在真实产物上：getSummary 只聚合体检数值字段，不得引用
        location/document/localStorage/navigator/window（凭据与页面上下文进不了摘要）。
        v670 审查修复：原「零泄漏」用例只对自己内联的正则自证、不触任何生产代码，
        属永绿假灯（#768 两轮审查同结论），按审查改写为对 05-diag-perf.js 的真实断言。"""
        src = (ROOT / "src" / "overlay" / "05-diag-perf.js").read_text(encoding="utf-8")
        start = src.index("function getSummary")
        end = src.index("function copySummary", start)
        body = src[start:end]
        for token in ("location", "document", "localStorage", "navigator", "window", "eval("):
            self.assertNotIn(token, body, f"getSummary 引用了 {token}（摘要只允许聚合数值字段）")

    def test_obsolete_runtime_files_do_not_overlap_active_files(self):
        import sync_plugin
        obsolete = set(getattr(sync_plugin, "OBSOLETE_RUNTIME_FILES", ()))
        active = set(sync_plugin.FILES) | set(sync_plugin.PLUGIN_ONLY_FILES)
        self.assertEqual(obsolete & active, set())


if __name__ == "__main__":
    unittest.main()
