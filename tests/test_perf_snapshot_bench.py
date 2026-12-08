# -*- coding: utf-8 -*-
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
BENCH = REPO / "tests" / "perf-snapshot-bench.py"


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


if __name__ == "__main__":
    unittest.main()
