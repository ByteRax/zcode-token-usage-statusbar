"""scripts/analyze_bundle.py 的契约用例（2026-12-15 三轮 F05/F08 ＋ 2026-12-16 §19-§23）：
raw 口径预算、硬限制（8MiB+1 高度可压缩也拦）、真实 ZIP 与估算口径区分、精确名功能分类、
增量并集与 ADDED/REMOVED/RENAMED/MODIFIED、全量文件增长检查、无效 ref 报错、预算配置校验、
ZIP 安全、历史输入完整性（不静默、不标假 ADDED）、统计口径字段、Manifest 联合检查、
资源级归因与治理建议。全部使用合成夹具，不读真实 Release。"""
import contextlib
import hashlib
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

MINI_RELEASE_TOOL = '''PLUGIN = "zcode-token-usage-statusbar"
MAX_FILE = 8 * 1024 * 1024
MAX_ASSET = 16 * 1024 * 1024
MAX_TOTAL = 64 * 1024 * 1024
SYNC_FILES = ("overlay.js", "quota-client.cjs")
SOURCES = (*SYNC_FILES, "hooks/hooks.json")
NAMES = ("LICENSE", "marketplace.json", "plugins/zcode-token-usage-statusbar/overlay.js",
         "plugins/zcode-token-usage-statusbar/quota-client.cjs",
         "plugins/zcode-token-usage-statusbar/hooks/hooks.json")
'''


def git(repo, *args):
    done = subprocess.run(["git", "-C", str(repo), *args], capture_output=True)
    if done.returncode != 0:
        raise AssertionError(f"git {args} 失败: {done.stderr.decode(errors='replace')[:200]}")
    return done.stdout.decode().strip()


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


def make_history_repo(td, second_commit=True):
    """合成 git 仓库夹具（§19/§21）：MINI release_tool.py + 全部 NAMES 文件，commit1 全量；
    second_commit=True 时 commit2 只改 overlay.js 内容（保持清单全集在树里），
    用于历史对比场景。返回仓库路径。"""
    import shutil
    td = Path(td)
    for name, data in synth_files().items():
        path = td / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    (td / "release_tool.py").write_text(MINI_RELEASE_TOOL)
    (td / "release_unpack.py").write_bytes((ROOT / "release_unpack.py").read_bytes())
    git(td, "init", "-q")
    git(td, "config", "user.email", "fixture@example.com")
    git(td, "config", "user.name", "fixture")
    git(td, "add", "-A")
    git(td, "commit", "-qm", "base")
    if second_commit:
        (td / "plugins" / "zcode-token-usage-statusbar" / "overlay.js").write_bytes(b"var v2 = 2;\n" * 100)
        git(td, "add", "-A")
        git(td, "commit", "-qm", "tweak overlay")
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

    # ---- §19 历史输入完整性 ----

    def test_history_blob_missing_is_incomplete_never_added(self):
        # §19(b)：声明存在但 blob 缺失（删除松散对象模拟浅克隆损坏）→ 显式 INCOMPLETE，
        # 增量整体不计（totals=None），缺失文件绝不标 ADDED
        import shutil
        with tempfile.TemporaryDirectory() as td:
            repo = make_history_repo(td)
            quota_sha = git(repo, "rev-parse", "HEAD:plugins/zcode-token-usage-statusbar/quota-client.cjs")
            loose = repo / ".git" / "objects" / quota_sha[:2] / quota_sha[2:]
            loose.chmod(0o644)   # git 把松散对象写成只读：Windows 上 unlink 只读文件被拒（POSIX 允许，每日巡检 2026-12-17）
            loose.unlink()
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                rc = bundle.main(["--root", str(repo), "--compare-ref", "HEAD", "--format", "json"])
            self.assertEqual(rc, 0)
            report = json.loads(stdout.getvalue())
            self.assertFalse(report["history"]["complete"])
            self.assertEqual(report["history"]["reason"], "blob_missing")
            self.assertIsNone(report["totals"])
            self.assertFalse(any(row.get("status") == "ADDED" for row in report["rows"]),
                             "缺失历史文件不得伪装成 ADDED")
            self.assertTrue(any(f.startswith("INCOMPLETE") and "blob_missing" in f
                                for f in report["budget_findings"]))
            # 当前侧文件照常出报行，但一律不带增量状态（增量整体未计算）
            quota_row = next(row for row in report["rows"]
                             if row["path"].endswith("quota-client.cjs"))
            self.assertNotIn("status", quota_row)
            self.assertNotIn("delta_bytes", quota_row)

    def test_history_manifest_absent_is_explicit_not_error(self):
        # §19(a)：历史 ref 无 release_tool.py（早于发布链）→ 明确 finding，退出 0，不算崩溃
        with tempfile.TemporaryDirectory() as td:
            repo = make_history_repo(td, second_commit=False)
            git(repo, "checkout", "--orphan", "early-root")
            git(repo, "rm", "-rf", "--quiet", ".")
            (repo / "README.md").write_text("hello\n")
            git(repo, "add", "-A")
            git(repo, "commit", "-qm", "early")
            for name, data in synth_files().items():   # 工作区放回未跟踪副本（当前侧可读）
                path = repo / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            (repo / "release_tool.py").write_text(MINI_RELEASE_TOOL)
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                rc = bundle.main(["--root", str(repo), "--compare-ref", "HEAD", "--format", "json"])
            self.assertEqual(rc, 0)
            report = json.loads(stdout.getvalue())
            self.assertFalse(report["history"]["complete"])
            self.assertEqual(report["history"]["reason"], "manifest_absent")
            self.assertTrue(any("INCOMPLETE" in f for f in report["budget_findings"]))
            self.assertIsNone(report["totals"])

    def test_history_parse_and_structure_failures_classified(self):
        # §19(e)/(f)：清单解析失败 / 结构不支持 → 分类为历史分析不完整，退出 0 带 finding
        with tempfile.TemporaryDirectory() as td:
            repo = make_history_repo(td, second_commit=False)
            broken = repo / "broken_tool.py"
            broken.write_text("PLUGIN = (\n")   # 语法错误
            blob = git(repo, "hash-object", "-w", str(broken))
            git(repo, "update-index", "--cacheinfo", f"100644,{blob},release_tool.py")
            tree = git(repo, "write-tree")
            commit = git(repo, "commit-tree", tree, "-p", "HEAD", "-m", "broken manifest")
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                rc = bundle.main(["--root", str(repo), "--compare-ref", commit, "--format", "json"])
            self.assertEqual(rc, 0)
            report = json.loads(stdout.getvalue())
            self.assertEqual(report["history"]["reason"], "manifest_parse")
            # 结构不支持：合法语法但缺 SOURCES 星号展开结构
            struct = repo / "struct_tool.py"
            struct.write_text('PLUGIN = "zcode-token-usage-statusbar"\nSYNC_FILES = ("overlay.js",)\n')
            blob2 = git(repo, "hash-object", "-w", str(struct))
            git(repo, "update-index", "--cacheinfo", f"100644,{blob2},release_tool.py")
            tree2 = git(repo, "write-tree")
            commit2 = git(repo, "commit-tree", tree2, "-p", "HEAD", "-m", "structure")
            stdout2 = io.StringIO()
            with contextlib.redirect_stdout(stdout2):
                rc = bundle.main(["--root", str(repo), "--compare-ref", commit2, "--format", "json"])
            self.assertEqual(rc, 0)
            report = json.loads(stdout2.getvalue())
            self.assertEqual(report["history"]["reason"], "unsupported_structure")

    def test_history_git_failure_classified_and_blocks_budget(self):
        # §19(d)：git 命令失败（ls-tree 不可用）→ 分类 git_failure；--check-budget 下 fail-closed 退出 1
        with tempfile.TemporaryDirectory() as td:
            repo = make_history_repo(td, second_commit=False)
            real_run = bundle.subprocess.run

            def failing_ls_tree(cmd, **kwargs):
                if "ls-tree" in cmd:
                    done = real_run(["git", "-C", cmd[cmd.index("-C") + 1], "version"], capture_output=True)
                    done.returncode = 128
                    return done
                return real_run(cmd, **kwargs)

            with mock.patch.object(bundle.subprocess, "run", side_effect=failing_ls_tree):
                stderr = io.StringIO()
                with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(io.StringIO()):
                    rc = bundle.main(["--root", str(repo), "--compare-ref", "HEAD",
                                      "--check-budget", "--format", "json"])
            self.assertEqual(rc, 1, "历史不完整在 --check-budget 下必须 fail-closed")
            stderr_txt = stderr.getvalue()
            self.assertIn("INCOMPLETE", stderr_txt)
            self.assertIn("git_failure", stderr_txt)

    def test_history_reads_use_resolved_commit_sha(self):
        # §19：main 解析一次 ref 后，ref_names/ref_files 都只收到固定 40 位 commit SHA
        with tempfile.TemporaryDirectory() as td:
            repo = make_history_repo(td)
            sha = git(repo, "rev-parse", "HEAD")
            self.assertRegex(sha, r"^[0-9a-f]{40}$")
            with mock.patch.object(bundle, "ref_names", wraps=bundle.ref_names) as spy_names, \
                 mock.patch.object(bundle, "ref_files", wraps=bundle.ref_files) as spy_files:
                stdout = io.StringIO()
                with contextlib.redirect_stdout(stdout):
                    rc = bundle.main(["--root", str(repo), "--compare-ref", "HEAD", "--format", "json"])
            self.assertEqual(rc, 0)
            self.assertEqual(spy_names.call_args[0][1], sha)
            self.assertEqual(spy_files.call_args[0][1], sha)

    # ---- §21 重命名治理 ----

    def test_renamed_same_content_is_renamed_not_added_removed(self):
        # §21：同 SHA 不同路径 → RENAMED（净增量 0），不产生 ADDED+REMOVED 夸大
        data = b"same" * 20
        rows, _, _ = bundle.collect_entries({"new/asset.js": data, "stay.js": b"stay"})
        base_rows, _, _ = bundle.collect_entries({"old/asset.js": data, "stay.js": b"stay"})
        bundle.apply_deltas(rows, base_rows)
        by_name = {row["path"]: row for row in rows}
        self.assertEqual(by_name["new/asset.js"]["status"], "RENAMED")
        self.assertEqual(by_name["new/asset.js"]["renamed_from"], "old/asset.js")
        self.assertEqual(by_name["new/asset.js"]["delta_bytes"], 0)
        self.assertNotIn("old/asset.js", by_name)
        totals = bundle.totals_summary(rows, base_rows)
        self.assertEqual(totals["status_counts"], {"UNCHANGED": 1, "RENAMED": 1})
        self.assertEqual(totals["total_raw_delta_bytes"], 0)
        budgets = dict(bundle.DEFAULT_BUDGETS, file_warn_bytes=1, file_review_bytes=2)
        self.assertEqual(bundle.growth_findings(rows, budgets), [], "重命名不得触发增长告警")

    # ---- §20 统计口径字段 ----

    def test_summary_declared_vs_actual_and_incomplete_marker(self):
        # §20：跳过条目 → 声明原始总量≠实际安全读取，complete=False，人类输出带统计不完整标记
        with tempfile.TemporaryDirectory() as td:
            zpath = Path(td) / "dup.zip"
            with zipfile.ZipFile(zpath, "w") as zf:
                zf.writestr("a.js", b"12345")
                zf.writestr("a.js", b"67890")   # 重复条目：声明 10B，安全读取 5B
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                rc = bundle.main(["--zip", str(zpath), "--format", "json"])
            self.assertEqual(rc, 0)
            report = json.loads(stdout.getvalue())
            summary = report["summary"]
            self.assertEqual(summary["declared_raw_bytes"], 10)
            self.assertEqual(summary["total_raw_bytes"], 5)
            self.assertEqual(summary["skipped_entries"], 1)
            self.assertFalse(summary["complete"])
            self.assertEqual(summary["declared_compressed_bytes"], 10)   # stored 条目
            self.assertEqual(report["zip_skipped_entries"], 1)
            table = io.StringIO()
            with contextlib.redirect_stdout(table):
                bundle.main(["--zip", str(zpath)])
            self.assertIn("[统计不完整]", table.getvalue())
            self.assertIn("健康结论不完整", table.getvalue())

    # ---- §21.1 Manifest 联合检查 ----

    def _release_zip_and_manifest(self, td, tamper="none"):
        """合成 Release ZIP ＋ release_unpack 可解析的清单；tamper 控制故意错声明。"""
        td = Path(td)
        zpath = td / "zcode-token-usage-statusbar-v1.2.3.zip"
        with zipfile.ZipFile(zpath, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
            zf.writestr("plugins/zcode-token-usage-statusbar/overlay.js", b"var z = 1;\n" * 50)
        payload = zpath.read_bytes()
        digest = hashlib.sha256(payload).hexdigest()
        if tamper == "sha":
            digest = "0" * 64
        size = len(payload) + (3 if tamper == "size" else 0)
        manifest = {"schemaVersion": 1, "repository": "smzdm/demo", "version": "1.2.3",
                    "tag": "v1.2.3", "pluginId": "zcode-token-usage-statusbar@zusage-marketplace",
                    "asset": {"name": zpath.name, "size": size, "sha256": digest}}
        mpath = td / "manifest.json"
        mpath.write_text(json.dumps(manifest))
        return zpath, mpath

    def test_release_manifest_check_match_and_mismatch(self):
        # §21.1：复用 release_unpack 协议解析——一致 → match=True；错声明 → HARD finding
        with tempfile.TemporaryDirectory() as td:
            repo = make_history_repo(td, second_commit=False)
            zpath, mpath = self._release_zip_and_manifest(td)
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                rc = bundle.main(["--zip", str(zpath), "--release-manifest", str(mpath),
                                  "--root", str(repo), "--format", "json"])
            self.assertEqual(rc, 0)
            report = json.loads(stdout.getvalue())
            self.assertTrue(report["manifest_check"]["match"])
            self.assertEqual(report["manifest_check"]["asset_name"], zpath.name)
            self.assertFalse(any(f.startswith("HARD") for f in report["budget_findings"]))
            zpath2, mpath2 = self._release_zip_and_manifest(td, tamper="sha")
            stdout2 = io.StringIO()
            with contextlib.redirect_stdout(stdout2):
                rc = bundle.main(["--zip", str(zpath2), "--release-manifest", str(mpath2),
                                  "--root", str(repo), "--format", "json"])
            self.assertEqual(rc, 0)
            report = json.loads(stdout2.getvalue())
            self.assertFalse(report["manifest_check"]["match"])
            self.assertTrue(any(f.startswith("HARD: Manifest") for f in report["budget_findings"]))

    def test_release_manifest_requires_zip_mode(self):
        with tempfile.TemporaryDirectory() as td:
            repo = make_history_repo(td, second_commit=False)
            _, mpath = self._release_zip_and_manifest(td)
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                rc = bundle.main(["--root", str(repo), "--release-manifest", str(mpath)])
            self.assertEqual(rc, 2)
            self.assertIn("--release-manifest 需要 --zip", stderr.getvalue())

    # ---- §22 资源级归因 ----

    def test_resources_attribution_types_duplicates_and_delta(self):
        import base64 as b64mod
        png = b"\x89PNG-fake-bytes" * 20
        encoded = b64mod.b64encode(png)
        js_a = (b"var icon = 'data:image/png;base64," + encoded + b"';"
                b"var css = '<style>.x{color:red}</style>';")
        files = {
            "plugins/zcode-token-usage-statusbar/overlay.js": js_a,
            "plugins/zcode-token-usage-statusbar/quota-client.cjs":
                b"var icon = 'data:image/png;base64," + encoded + b"';",
            "token_pricing.py": b"PRICE = {'gpt': 1}\n" * 50,
        }
        product_map = {"overlay.js": ("overlay.js", "src/overlay")}
        rows = bundle.scan_resources(files, product_map=product_map)
        kinds = {row["resource_type"]: row for row in rows}
        png_row = kinds["base64 PNG"]
        self.assertEqual(png_row["count"], 2)
        self.assertEqual(png_row["decoded_bytes"], len(png) * 2)
        self.assertEqual(png_row["encoded_bytes"], len(encoded) * 2)
        self.assertEqual(png_row["duplicate_group"],
                         "plugins/zcode-token-usage-statusbar/overlay.js")
        self.assertEqual(png_row["product"], "overlay.js")
        self.assertEqual(png_row["source_path"], "src/overlay")
        self.assertGreater(png_row["compressed_estimate"], 0)
        self.assertIn("语料/词典", kinds)
        self.assertEqual(kinds["语料/词典"]["encoded_bytes"], None)
        self.assertEqual(kinds["语料/词典"]["source_bytes"], len(files["token_pricing.py"]))
        self.assertIn("内嵌 CSS", kinds)
        # delta：与完整历史同组对账——历史已有同内容 → 0；历史没有 → 新增全额
        base_files = {"plugins/zcode-token-usage-statusbar/overlay.js":
                      b"var icon = 'data:image/png;base64," + encoded + b"';"}
        delta_rows = bundle.scan_resources(files, product_map=product_map, base_files=base_files)
        delta_kinds = {row["resource_type"]: row for row in delta_rows}
        # delta 口径＝文件内字面占用之差（含 data: 前缀）：当前 2 处 − 历史 1 处
        self.assertEqual(delta_kinds["base64 PNG"]["delta_bytes"],
                         len(b"data:image/png;base64,") + len(encoded))
        self.assertEqual(delta_kinds["语料/词典"]["delta_bytes"], len(files["token_pricing.py"]))
        # 无历史 → delta_bytes 为 None（不算增长率）
        self.assertTrue(all(row["delta_bytes"] is None for row in rows))

    def test_resources_scan_skips_config_and_json(self):
        import base64 as b64mod
        encoded = b64mod.b64encode(b"\x89PNG" * 8)
        files = {
            "plugins/zcode-token-usage-statusbar/.mcp.json": b'{"i": "data:image/png;base64,' + encoded + b'"}',
            "plugins/zcode-token-usage-statusbar/hooks/hooks.json":
                b'{"cmd": "data:image/png;base64,' + encoded + b'"}',
        }
        self.assertEqual(bundle.scan_resources(files), [], "JSON 配置不参与资源扫描")

    # ---- §23 治理建议 ----

    def test_advisories_kinds_benefits_and_contract_exclusion(self):
        text = b"var shared = 1;\n" * 300
        rows, _, _ = bundle.collect_entries({
            "plugins/zcode-token-usage-statusbar/overlay.js": text,
            "plugins/zcode-token-usage-statusbar/quota-client.cjs": text,
        })
        import base64 as b64mod
        png = b"\x89PNG-big" * 400
        encoded = b64mod.b64encode(png)
        resources = [{"product": None, "source_path": "src/overlay", "feature": "浮层状态条",
                      "resource_type": "base64 PNG", "count": 1,
                      "source_bytes": len(encoded), "encoded_bytes": len(encoded),
                      "decoded_bytes": len(png), "compressed_estimate": len(png) // 2,
                      "duplicate_group": None, "delta_bytes": None}]
        budgets = dict(bundle.DEFAULT_BUDGETS, file_warn_bytes=100)
        product_map = {"overlay.js": ("overlay.js", "src/overlay")}
        advisories = bundle.build_advisories(rows, resources, budgets, product_map=product_map)
        kinds = {item["kind"] for item in advisories}
        self.assertIn("可去重", kinds)
        self.assertIn("可无损精简", kinds)
        self.assertIn("不建议改", kinds)
        for item in advisories:
            self.assertIn("method", item)
            self.assertIn("risk", item)
            self.assertIn("benefit_bytes", item)
        dedup = next(item for item in advisories if item["kind"] == "可去重")
        self.assertEqual(dedup["benefit_bytes"], len(text))
        self.assertTrue(all(item["benefit_bytes"] is None or isinstance(item["benefit_bytes"], int)
                            for item in advisories))
        # 契约强制的成对清单（.zcode-plugin/.claude-plugin plugin.json）不得给出去重建议
        contract_rows, _, _ = bundle.collect_entries({
            "plugins/zcode-token-usage-statusbar/.zcode-plugin/plugin.json": b"{}",
            "plugins/zcode-token-usage-statusbar/.claude-plugin/plugin.json": b"{}",
        })
        self.assertEqual(bundle.build_advisories(contract_rows, [], budgets, product_map={}),
                         [])


if __name__ == "__main__":
    unittest.main()
