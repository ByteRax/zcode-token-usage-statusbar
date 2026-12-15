"""scripts/analyze_bundle.py 的契约用例：体积归因、真实 ZIP 压缩字节与估算的区分、
重复资源分组、软预算两级判定与增量对比。全部使用合成夹具，不读真实 Release。"""
import contextlib
import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import load_module

ROOT = Path(__file__).resolve().parents[1]
bundle = load_module("analyze_bundle_under_test", ROOT / "scripts" / "analyze_bundle.py")


def synth_files():
    text = b"var x = 1;\n" * 100
    return {
        "LICENSE": b"MIT\n",
        "marketplace.json": b'{"name": "zusage-marketplace"}',
        "plugins/zcode-token-usage-statusbar/overlay.js": text,
        "plugins/zcode-token-usage-statusbar/quota-client.cjs": text,   # 与 overlay 同内容 → 重复组
        "plugins/zcode-token-usage-statusbar/hooks/hooks.json": b"{}\n",
    }


class AnalyzeBundleTests(unittest.TestCase):
    def test_rows_categories_feature_and_duplicate_group(self):
        rows, summary = bundle.collect_entries(synth_files())
        by_name = {row["path"]: row for row in rows}
        self.assertEqual(by_name["plugins/zcode-token-usage-statusbar/overlay.js"]["category"], "js")
        self.assertEqual(by_name["plugins/zcode-token-usage-statusbar/overlay.js"]["feature"], "浮层状态条")
        self.assertEqual(by_name["plugins/zcode-token-usage-statusbar/quota-client.cjs"]["feature"], "额度")
        self.assertEqual(summary["file_count"], 5)
        self.assertEqual(by_name["plugins/zcode-token-usage-statusbar/quota-client.cjs"]["duplicate_group"],
                         "plugins/zcode-token-usage-statusbar/overlay.js")
        self.assertIsNone(by_name["LICENSE"]["duplicate_group"])

    def test_estimate_never_claimed_as_zip_truth(self):
        rows, summary = bundle.collect_entries(synth_files())
        self.assertTrue(all(row["compressed_kind"] == "deflate9-estimate" for row in rows))
        self.assertEqual(summary["compressed_kind"], "deflate9-estimate")
        with tempfile.TemporaryDirectory() as td:
            zpath = Path(td) / "fake.zip"
            with zipfile.ZipFile(zpath, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
                for name, data in synth_files().items():
                    zf.writestr(name, data)
            zfiles, zcompressed = bundle.zip_entries(zpath)
            zip_rows, zip_summary = bundle.collect_entries(zfiles, compressed=zcompressed, zip_mode=True)
            self.assertTrue(all(row["compressed_kind"] == "zip-entry" for row in zip_rows))
            by_name = {row["path"]: row for row in zip_rows}
            estimate = {row["path"]: row for row in rows}
            # 同一文件两种口径都在，但「估算 ≠ 冒充真实」：字段可不同，来源标记必须不同
            self.assertEqual(by_name["LICENSE"]["raw_bytes"], estimate["LICENSE"]["raw_bytes"])
        self.assertEqual(len(zip_rows), 5, "伪条目不得混进报告")

    def test_budget_levels_and_check_budget_exit_code(self):
        import os as _os
        payload = _os.urandom(200)   # 不可压：compressed ≈ raw，阈值判定才与 raw 同向
        rows, summary = bundle.collect_entries({"plugins/a/overlay.js": payload})
        budgets = dict(bundle.DEFAULT_BUDGETS, file_warn_bytes=50, file_review_bytes=90)
        self.assertEqual(bundle.budget_status(100, 100, budgets), "REVIEW")
        self.assertEqual(bundle.budget_status(70, 70, budgets), "WARN")
        self.assertEqual(bundle.budget_status(10, 10, budgets), "OK")
        findings = bundle.budget_verdict(summary, rows, dict(
            bundle.DEFAULT_BUDGETS, file_warn_bytes=50, file_review_bytes=90,
            zip_warn_bytes=0, zip_review_bytes=100000), deltas_applied=False)
        self.assertTrue(any(f.startswith("REVIEW") for f in findings))

    def test_delta_and_growth_findings(self):
        rows, _ = bundle.collect_entries({"plugins/a/overlay.js": b"x" * 120})  # raw 增量对比用 raw 口径
        base_rows, _ = bundle.collect_entries({"plugins/a/overlay.js": b"x" * 100})
        bundle.apply_deltas(rows, base_rows)
        self.assertEqual(rows[0]["delta_bytes"], 20)
        self.assertAlmostEqual(rows[0]["delta_percent"], 20.0)
        findings = bundle.budget_verdict({"total_compressed_bytes": 0}, rows,
                                         dict(bundle.DEFAULT_BUDGETS, zip_warn_bytes=0,
                                              zip_review_bytes=10 ** 9), deltas_applied=True)
        self.assertTrue(any("增长 20.0%" in f for f in findings))

    def test_cli_json_and_budget_exit_codes(self):
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            for name, data in synth_files().items():
                path = td / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                rc = bundle.main(["--root", str(td), "--format", "json"])
            self.assertEqual(rc, 0)
            report = json.loads(stdout.getvalue())
            self.assertEqual(report["summary"]["file_count"], 5)
            # 强制审查级：把审查线压到 1 字节 → --check-budget 必须退出 1
            budget_path = td / "budgets.json"
            budget_path.write_text(json.dumps(dict(bundle.DEFAULT_BUDGETS, file_warn_bytes=1,
                                                   file_review_bytes=2, zip_warn_bytes=1,
                                                   zip_review_bytes=2)))
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                rc = bundle.main(["--root", str(td), "--check-budget", "--budget-json", str(budget_path)])
            self.assertEqual(rc, 1)
            self.assertIn("REVIEW", stderr.getvalue())

    def test_analyzer_never_touches_paths_outside_release_names(self):
        # 只读 Release 清单口径的文件：清单外的本地数据（这里放一个蜜罐文件）不允许出现在报告里。
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            (td / "plugins" / "zcode-token-usage-statusbar").mkdir(parents=True)
            (td / "plugins" / "zcode-token-usage-statusbar" / "overlay.js").write_bytes(b"var a=1;\n")
            (td / "local-secret.json").write_bytes(b'{"secret": true}')
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                rc = bundle.main(["--root", str(td), "--format", "json"])
            self.assertEqual(rc, 0)
            report = json.loads(stdout.getvalue())
            self.assertNotIn("local-secret.json", [row["path"] for row in report["rows"]])


if __name__ == "__main__":
    unittest.main()
