"""scripts/analyze_bundle.py 的契约用例（2026-12-15 三轮 F05/F08）：
raw 口径预算、硬限制（8MiB+1 高度可压缩也拦）、真实 ZIP 与估算口径区分、精确名功能分类、
增量并集与 ADDED/REMOVED/MODIFIED、全量文件增长检查、无效 ref 报错、预算配置校验、ZIP 安全。
全部使用合成夹具，不读真实 Release。"""
import contextlib
import io
import json
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import load_module

ROOT = Path(__file__).resolve().parents[1]
bundle = load_module("analyze_bundle_under_test", ROOT / "scripts" / "analyze_bundle.py")

HARD_LIMITS = {"max_file": 8 * 1024 * 1024, "max_asset": 16 * 1024 * 1024,
               "max_total": 64 * 1024 * 1024, "max_manifest": 256 * 1024}


def make_fixture(td):
    """合成夹具根：NAMES 文件 + release_tool.py（分析器要读清单与硬限制）。"""
    import shutil
    td = Path(td)
    for name, data in synth_files().items():
        path = td / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    shutil.copyfile(ROOT / "release_tool.py", td / "release_tool.py")
    return td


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
    def test_rows_categories_exact_feature_and_duplicate_group(self):
        rows, summary, _ = bundle.collect_entries(synth_files())
        by_name = {row["path"]: row for row in rows}
        self.assertEqual(by_name["plugins/zcode-token-usage-statusbar/overlay.js"]["category"], "js")
        self.assertEqual(by_name["plugins/zcode-token-usage-statusbar/overlay.js"]["feature"], "浮层状态条")
        # §17.6：精确名优先——marketplace.json 不因含 market 归入行情
        self.assertEqual(by_name["marketplace.json"]["feature"], "分发契约")
        self.assertEqual(summary["file_count"], 5)
        self.assertEqual(by_name["plugins/zcode-token-usage-statusbar/quota-client.cjs"]["duplicate_group"],
                         "plugins/zcode-token-usage-statusbar/overlay.js")
        self.assertIsNone(by_name["LICENSE"]["duplicate_group"])

    def test_estimate_never_claimed_as_zip_truth(self):
        rows, summary, _ = bundle.collect_entries(synth_files())
        self.assertTrue(all(row["compressed_kind"] == "estimated_deflate" for row in rows))
        with tempfile.TemporaryDirectory() as td:
            zpath = Path(td) / "fake.zip"
            with zipfile.ZipFile(zpath, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
                for name, data in synth_files().items():
                    zf.writestr(name, data)
            zfiles, zcompressed, zip_bytes, findings, _skipped = bundle.zip_entries(zpath, HARD_LIMITS)
            zip_rows, _, _ = bundle.collect_entries(zfiles, compressed=zcompressed,
                                                    hard_limits=HARD_LIMITS)
            self.assertTrue(all(row["compressed_kind"] == "zip-entry" for row in zip_rows))
            self.assertEqual(len(zip_rows), 5, "伪条目不得混进报告")
            self.assertGreater(zip_bytes, sum(zcompressed.values()),
                               "ZIP 文件字节 ＞ 条目压缩之和（开销独立上报）")

    def test_f05_single_file_budget_uses_raw_bytes(self):
        # 8 MiB+1 的高度可压缩文件：压缩后只有几 KiB，也必须按 raw 识别超硬限制（F05 §16.3）
        payload = b"A" * (8 * 1024 * 1024 + 1)
        rows, _, findings = bundle.collect_entries({"plugins/a/overlay.js": payload},
                                                   hard_limits=HARD_LIMITS)
        self.assertTrue(any(f.startswith("HARD") for f in findings), findings)
        self.assertEqual(rows[0]["budget_status"], "REVIEW", "raw 超软审查线（口径一致，双红）")

    def test_budget_levels_soft_follows_raw(self):
        # §16.1/F05：软预算与硬限制同按 raw——高度可压缩的超大文件两级都红，不因压缩比漏报
        budgets = dict(bundle.DEFAULT_BUDGETS, file_warn_bytes=50, file_review_bytes=90)
        self.assertEqual(bundle.budget_levels(95, 10, budgets, HARD_LIMITS)[0], "REVIEW")
        self.assertEqual(bundle.budget_levels(70, 10, budgets, HARD_LIMITS)[0], "WARN")
        self.assertEqual(bundle.budget_levels(10, 200, budgets, HARD_LIMITS)[0], "OK")
        level, hard = bundle.budget_levels(8 * 1024 * 1024 + 1, 10, budgets, HARD_LIMITS)
        self.assertEqual(level, "REVIEW")
        self.assertIn("超过硬限制", hard)

    def test_cli_missing_required_file_is_an_error_not_a_skip(self):
        # 半量夹具（有 release_tool.py 与部分清单文件）：缺失的必需文件报错退出，不静默跳过
        with tempfile.TemporaryDirectory() as td:
            td = make_fixture(td)
            (td / "plugins" / "zcode-token-usage-statusbar" / "overlay.js").unlink()
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                rc = bundle.main(["--root", str(td)])
            self.assertEqual(rc, 2)
            self.assertIn("必需文件缺失", stderr.getvalue())

    def test_cli_invalid_ref_exits_nonzero_with_message(self):
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            rc = bundle.main(["--compare-ref", "definitely-not-a-ref"])
        self.assertEqual(rc, 2)
        self.assertIn("无效 Git ref", stderr.getvalue())

    def test_cli_bad_budget_config_exits_two(self):
        with tempfile.TemporaryDirectory() as td:
            td = make_fixture(td)
            bad = td / "bad.json"
            bad.write_text('{"unknown_field": 1}')
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                rc = bundle.main(["--root", str(td), "--budget-json", str(bad)])
            self.assertEqual(rc, 2)
            self.assertIn("未知预算字段", stderr.getvalue())
            worse = td / "worse.json"
            worse.write_text(json.dumps({"file_warn_bytes": 100, "file_review_bytes": 50}))
            with contextlib.redirect_stderr(stderr):
                rc = bundle.main(["--root", str(td), "--budget-json", str(worse)])
            self.assertEqual(rc, 2)
            (td / "broken.json").write_text("{not json")
            with contextlib.redirect_stderr(stderr):
                rc = bundle.main(["--root", str(td), "--budget-json", str(td / "broken.json")])
            self.assertEqual(rc, 2)

    def test_cli_check_budget_flags_review_and_hard(self):
        with tempfile.TemporaryDirectory() as td:
            td = make_fixture(td)
            budget_path = td / "budgets.json"
            budget_path.write_text(json.dumps(dict(bundle.DEFAULT_BUDGETS, file_warn_bytes=1,
                                                   file_review_bytes=2, zip_warn_bytes=1,
                                                   zip_review_bytes=2)))
            # rc=1 用真实仓库根（NAMES 文件全集）；合成夹具缺清单文件按输入错误处理
            stderr, stdout = io.StringIO(), io.StringIO()
            with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(stdout):
                rc = bundle.main(["--root", str(ROOT), "--check-budget", "--budget-json", str(budget_path)])
            self.assertEqual(rc, 1)
            self.assertIn("REVIEW", stderr.getvalue())

    def test_delta_statuses_added_removed_modified_and_totals(self):
        # 方向：base 有、当前没有 → REMOVED（真实收益）；当前有、base 没有 → ADDED（计入增长）
        rows, _, _ = bundle.collect_entries({"a.js": b"x" * 120, "b.js": b"y"})
        base_rows, _, _ = bundle.collect_entries({"a.js": b"x" * 100, "b.js": b"y", "gone.js": b"z" * 30})
        bundle.apply_deltas(rows, base_rows)
        by_name = {row["path"]: row for row in rows}
        self.assertEqual(by_name["a.js"]["status"], "MODIFIED")
        self.assertEqual(by_name["b.js"]["status"], "UNCHANGED")
        self.assertEqual(by_name["gone.js"]["status"], "REMOVED")
        self.assertEqual(by_name["gone.js"]["delta_bytes"], -30)
        added = [row for row in rows if row["status"] == "ADDED"]
        self.assertEqual(len(added), 0)
        rows2, _, _ = bundle.collect_entries({"a.js": b"x" * 100, "new.js": b"n" * 40})
        base2, _, _ = bundle.collect_entries({"a.js": b"x" * 100})
        bundle.apply_deltas(rows2, base2)
        by_name2 = {row["path"]: row for row in rows2}
        self.assertEqual(by_name2["new.js"]["status"], "ADDED")
        self.assertEqual(by_name2["new.js"]["delta_bytes"], 40)
        totals = bundle.totals_summary(rows2, base2)
        self.assertEqual(totals["total_raw_delta_bytes"], 40)

    def test_growth_findings_cover_all_files_not_only_top_five(self):
        # §17.1：预算检查覆盖全部增长文件（Top N 只是展示）
        rows = []
        for index in range(8):
            rows.append({"path": f"f{index}.js", "raw_bytes": 200, "compressed_bytes": 200,
                         "compressed_kind": "estimated_deflate", "sha256": str(index),
                         "duplicate_group": None, "status": "MODIFIED",
                         "delta_bytes": 200, "delta_percent": 50.0, "budget_status": "OK"})
        budgets = dict(bundle.DEFAULT_BUDGETS, pr_growth_warn_percent=10,
                       pr_growth_review_percent=30)
        findings = bundle.growth_findings(rows, budgets)
        self.assertEqual(len(findings), 8, "8 个超线文件都得报")

    def test_ref_names_parses_historical_release_tool(self):
        names = bundle.ref_names(ROOT, "HEAD")
        self.assertIn("LICENSE", names)
        self.assertIn("plugins/zcode-token-usage-statusbar/overlay.js", names)
        with self.assertRaises(ValueError):
            bundle.ref_names(ROOT, "HEAD~999999")

    def test_zip_safety_guards(self):
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            dup = td / "dup.zip"
            with zipfile.ZipFile(dup, "w") as zf:
                zf.writestr("a.js", b"1")
                zf.writestr("a.js", b"2")
            _, _, _, findings, _ = bundle.zip_entries(dup, HARD_LIMITS)
            self.assertTrue(any("重复条目" in f for f in findings))
            # 超限条目按元数据识别（8 MiB+1 高度可压缩也不做无界解压）
            big = td / "big.zip"
            with zipfile.ZipFile(big, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
                zf.writestr("big.js", b"A" * (8 * 1024 * 1024 + 1))
            _, _, _, big_findings, _ = bundle.zip_entries(big, HARD_LIMITS)
            self.assertTrue(any("超过单文件硬限制" in f for f in big_findings), big_findings)
            self.assertNotIn("big.js", bundle.zip_entries(big, HARD_LIMITS)[0])

    def test_cli_json_report_includes_overhead_and_statuses(self):
        # zip 模式不依赖 NAMES 文件全集：结构/开销字段用合成 ZIP 验证；清单缺失错误另测
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            zpath = td / "fake.zip"
            with zipfile.ZipFile(zpath, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
                for name, data in synth_files().items():
                    zf.writestr(name, data)
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                rc = bundle.main(["--zip", str(zpath), "--format", "json"])
            self.assertEqual(rc, 0)
            report = json.loads(stdout.getvalue())
            self.assertEqual(report["summary"]["file_count"], 5)
            self.assertGreater(report["zip_file_bytes"], report["summary"]["total_compressed_bytes"])
            self.assertGreaterEqual(report["zip_overhead_bytes"], 0)

    def test_cli_json_full_names_report_on_real_tree(self):
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            rc = bundle.main(["--root", str(ROOT), "--format", "json", "--top", "0"])
        self.assertEqual(rc, 0)
        report = json.loads(stdout.getvalue())
        self.assertNotIn("local-secret.json", [row["path"] for row in report["rows"]])


if __name__ == "__main__":
    unittest.main()
