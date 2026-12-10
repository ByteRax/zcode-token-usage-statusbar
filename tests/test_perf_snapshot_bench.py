# -*- coding: utf-8 -*-
import io
import json
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
BENCH = REPO / "tests" / "perf-snapshot-bench.py"
if str(REPO) not in sys.path:   # 直跑本文件（python3 tests/test_perf_snapshot_bench.py）时 tests.helpers 也可解析
    sys.path.insert(0, str(REPO))

from tests.helpers.py_test_support import load_module


class PerfSnapshotBenchSmokeTests(unittest.TestCase):
    def run_bench(self, *args):
        env = os.environ.copy()
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        return subprocess.run([sys.executable, "-B", str(BENCH), *args], capture_output=True,
                              text=True, encoding="utf-8", env=env, timeout=90)

    def test_warm_scale_200_smoke(self):
        proc = self.run_bench("--scale", "200", "--samples", "1", "--scenario", "warm")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        report = json.loads(proc.stdout)
        warm = report["scenarios"]["warm"]
        self.assertEqual(warm["n"], 1)
        self.assertEqual(len(warm["samples_ms"]), 1)
        self.assertGreaterEqual(warm["samples_ms"][0], 0)
        self.assertEqual(report["fixture"]["rows"], 276)
        self.assertRegex(report["worktree_hash"], r"^[0-9a-f]{64}$")

    def test_sql_and_memory_scale_200_smoke(self):
        for mode in ("sql", "memory"):
            with self.subTest(mode=mode):
                proc = self.run_bench("--scale", "200", "--samples", "1", "--mode", mode)
                self.assertEqual(proc.returncode, 0, proc.stderr)
                report = json.loads(proc.stdout)
                self.assertIn("cold", report["scenarios"])
                if mode == "sql":
                    self.assertGreater(report["scenarios"]["cold"]["statements"], 0)
                else:
                    self.assertGreater(report["scenarios"]["cold"]["tracemalloc_peak_mib"], 0)

    def test_invalid_scenario_and_child_failure_exit_nonzero(self):
        bad = self.run_bench("--scale", "200", "--samples", "1", "--scenario", "not-a-scenario")
        self.assertNotEqual(bad.returncode, 0)
        self.assertIn("not valid", bad.stderr)
        missing = self.run_bench("--worker", "cold", "--db", "/definitely/missing/db.sqlite")
        self.assertNotEqual(missing.returncode, 0)
        self.assertIn("perf-snapshot-bench:", missing.stderr)

    def test_serve_first_smoke(self):
        proc = self.run_bench("--scale", "200", "--samples", "1", "--scenario", "serve_first")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        report = json.loads(proc.stdout)
        self.assertEqual(report["scenarios"]["serve_first"]["n"], 1)
        self.assertEqual(report["run"]["scenarios"], ["serve_first"])
        self.assertRegex(report["fixture"]["sha256"], r"^[0-9a-f]{64}$")

    def test_report_is_utf8_json_under_legacy_stdio_code_page(self):
        """端到端：子进程钉传统代码页（PYTHONIOENCODING=gbk:strict）并摘掉 PYTHONUTF8——宿主只给工具 shell
        注入 PYTHONUTF8，按 UTF-8 读报告的调用方在没有这层注入时才暴露。严格解码，不吞错。
        报告在 time.tzname 非 ASCII 的机器（中文 Windows）上带中文，未钉 UTF-8 时这里 UnicodeDecodeError；
        ASCII 时区名的机器上内容退化为纯英文，机制由下一条用例守住。"""
        env = os.environ.copy()
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env.pop("PYTHONUTF8", None)
        env["PYTHONIOENCODING"] = "gbk:strict"
        proc = subprocess.run([sys.executable, "-B", str(BENCH), "--scale", "200", "--samples", "1",
                               "--scenario", "serve_first"], capture_output=True, env=env, timeout=90)
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", "replace"))
        report = json.loads(proc.stdout.decode("utf-8"))
        self.assertEqual(report["run"]["scenarios"], ["serve_first"])
        self.assertEqual(report["run"]["timezone"], list(time.tzname))


class PerfSnapshotBenchStdioTests(unittest.TestCase):
    def test_pin_utf8_stdio_rewrites_legacy_code_page_streams(self):
        """机制锁（任何平台都咬得到）：两路 stdio 换成 GBK 文本流，钉完再写中文，落盘字节须是 UTF-8。"""
        bench = load_module("perf_snapshot_bench_under_test", BENCH)
        out, err = io.BytesIO(), io.BytesIO()
        out_wrap = io.TextIOWrapper(out, encoding="gbk")
        err_wrap = io.TextIOWrapper(err, encoding="gbk")
        saved = sys.stdout, sys.stderr
        try:
            sys.stdout, sys.stderr = out_wrap, err_wrap
            bench.pin_utf8_stdio()
            sys.stdout.write("中国标准时间")
            sys.stderr.write("巡检：失败")
            sys.stdout.flush()
            sys.stderr.flush()
        finally:
            sys.stdout, sys.stderr = saved
            out_wrap.detach()   # 不关底层缓冲，字节留待读回
            err_wrap.detach()
        self.assertEqual(out.getvalue(), "中国标准时间".encode("utf-8"))
        self.assertEqual(err.getvalue(), "巡检：失败".encode("utf-8"))
        # errors="replace"：UTF-8 编不出的孤立代理项写成 ? 而不是抛 UnicodeEncodeError（去掉 errors 参数即红）。
        # 两路都换成假流：pin 会就地改写传入的流，只换 stdout 的话测试进程真实的 stderr 会被改成 UTF-8 且不还原
        out2, err2 = io.BytesIO(), io.BytesIO()
        wrap2 = io.TextIOWrapper(out2, encoding="gbk")
        wrap2err = io.TextIOWrapper(err2, encoding="gbk")
        saved_streams = sys.stdout, sys.stderr
        try:
            sys.stdout, sys.stderr = wrap2, wrap2err
            bench.pin_utf8_stdio()
            sys.stdout.write("\ud800")
            sys.stdout.flush()
        finally:
            sys.stdout, sys.stderr = saved_streams
            wrap2.detach()
            wrap2err.detach()
        self.assertEqual(out2.getvalue(), b"?")


if __name__ == "__main__":
    unittest.main()
