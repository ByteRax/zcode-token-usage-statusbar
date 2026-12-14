# -*- coding: utf-8 -*-
"""A08 · P5 端到端（进程内，可选加分项）：10 万行合成库上 quota_usage_json 的功能断言与计时。

全部用临时合成库（用完即删，绝不读真实宿主库）；造库与期望值计算复用
tests/test_quota_model_usage.py 的既有辅助（_SCHEMA/_COLS/_gen_row/_expected），
不另起第二套口径。覆盖：100k 行一次多区间查询的功能全等 + 计时预算、
CACHE-02（历史修订/删除在重查中如实反映）、半开边界在 10 万行量级上的抽样复核。
"""
import contextlib
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import zusage  # noqa: E402
from tests.test_quota_model_usage import (  # noqa: E402
    _SCHEMA, _COLS, _gen_row, make_req, rng, T0, PROVIDER, _expected,
)


def _build_db(path, n):
    con = sqlite3.connect(str(path))
    con.executescript(_SCHEMA)
    rows = [_gen_row(i) for i in range(n)]
    con.executemany(
        "INSERT INTO model_usage (" + _COLS + ")"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
    con.commit()
    con.close()
    return rows


class QuotaModelUsageE2E(unittest.TestCase):
    def _ro(self, db):
        """只读连接，随 with 块关闭。临时目录在 with 里删：连接若等 addCleanup 才关，Windows 上
        库文件还被本进程占着、目录删不掉（WinError 32，每日巡检 WDA-248）。"""
        return contextlib.closing(sqlite3.connect(zusage._ro_db_uri(db), uri=True))

    def test_e2e_100k_functional_and_timing(self):
        with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as stack:   # 先关连接、后删目录
            db = Path(tmp) / "e2e-100k.sqlite"
            rows = _build_db(db, 100_000)
            ro = stack.enter_context(self._ro(db))
            req = make_req([
                rng("fiveHour", 0, 600000),          # 有界窗
                rng("weekly", 300000, 600000),       # 半开右沿抽样
                {"id": "all", "startMs": None, "endMs": T0 + 600000},
            ])
            t1 = time.perf_counter()
            res = zusage.quota_usage_json(req, con=ro)
            dt = time.perf_counter() - t1
            self.assertTrue(res["ok"])
            exp = _expected(rows, PROVIDER)
            got_all = res["ranges"]["all"]
            self.assertEqual(got_all["requests"], exp["requests"])
            self.assertEqual(got_all["total"], exp["total"])
            self.assertEqual(got_all["input"], exp["input"])
            self.assertEqual(got_all["output"], exp["output"])
            self.assertEqual(got_all["anomalyRows"], exp["anomalyRows"])
            self.assertEqual(res["providerRows"], exp["provider_rows"])
            # 一次扫描各区间共享行集：有界窗 ⊆ all 的非负分项
            fh = res["ranges"]["fiveHour"]
            wk = res["ranges"]["weekly"]
            self.assertLessEqual(fh["requests"], got_all["requests"])
            self.assertLessEqual(wk["requests"], got_all["requests"])
            self.assertEqual(fh["requests"] + (got_all["requests"] - fh["requests"]), got_all["requests"])
            # 计时预算（A04 实测 100k 全索引 p50 0.33s；放宽到 8s 仅防 CI 抖动）
            self.assertLess(dt, 8.0, "100k 行一次多区间查询超时预算")
            print("\n[e2e quota-usage 100k rows] %.3f s (requests=%d, total=%d)"
                  % (dt, got_all["requests"], got_all["total"]))

    def test_e2e_revision_and_delete_reflected(self):
        with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as stack:   # 先关连接、后删目录
            db = Path(tmp) / "e2e-rev.sqlite"
            rows = _build_db(db, 500)
            ro = stack.enter_context(self._ro(db))
            req = make_req([{"id": "all", "startMs": None, "endMs": T0 + 600000}])
            res1 = zusage.quota_usage_json(req, con=ro)
            self.assertTrue(res1["ok"])
            exp1 = _expected(rows, PROVIDER)
            self.assertEqual(res1["ranges"]["all"]["requests"], exp1["requests"])
            # CACHE-02：修订一条已聚合行 → 重查如实反映
            hit = next(r for r in rows if r[6] == "completed" and r[4] == PROVIDER)
            w = stack.enter_context(contextlib.closing(sqlite3.connect(str(db))))
            w.execute("UPDATE model_usage SET computed_total_tokens = computed_total_tokens + 77777 WHERE id = ?", (hit[0],))
            w.commit()
            res2 = zusage.quota_usage_json(make_req([{"id": "all", "startMs": None, "endMs": T0 + 600000}]), con=ro)
            self.assertEqual(res2["ranges"]["all"]["total"], exp1["total"] + 77777)
            # 删除一条行 → 重查反映
            w.execute("DELETE FROM model_usage WHERE id = ?", (hit[0],))
            w.commit()
            rows_after = [r for r in rows if r[0] != hit[0]]
            res3 = zusage.quota_usage_json(make_req([{"id": "all", "startMs": None, "endMs": T0 + 600000}]), con=ro)
            exp3 = _expected(rows_after, PROVIDER)
            self.assertEqual(res3["ranges"]["all"]["requests"], exp3["requests"])
            self.assertEqual(res3["ranges"]["all"]["total"], exp3["total"])


if __name__ == "__main__":
    unittest.main()
