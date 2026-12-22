# -*- coding: utf-8 -*-
"""RaxBox Performance P2 查询层：requests／history／trace／models、游标与隔离降级。

对账基准（P2 接口冻结 §1/§2/§4/§5/§8/§10，specs/raxbox-performance.md §5/§6）：
- 指标纯函数与聚合的手算期望直接对 tests/helpers/perf_scenarios.json 断言（A04 桩区块与
  合并后的 A04 真实现都必须满足同一批用例）；
- T10 严格 reader：新操作只走 default_context + open_context（无普通连接回退）、坏库、
  忙锁（busy_timeout + 整体重试一次）、缺必需列 UNSUPPORTED、参数绑定（注入串无效）；
- T12 隔离：双 HOME 双库同 session id 不串、游标跨源不互认、逐层未知键与未知枚举拒绝；
- T14 降级：WorkBuddy 四操作 UNSUPPORTED、未知宿主、远端身份、单文件远端逐字节相同。

全部合成数据；子进程用最小环境与临时 HOME，不读个人配置、不联网。
运行：python3 -B -m unittest tests.test_perf_ops
"""
import io
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tests.helpers import perf_fixture as fx  # noqa: E402
from tests.helpers.py_test_support import load_module  # noqa: E402

zusage = load_module("perf_ops_zusage", REPO / "zusage.py")

T0 = fx.T0


class EnvCase(unittest.TestCase):
    """临时目录 + 进程内库路径隔离（zusage.DB_PATH 模块量 + env 双钉，退出恢复）。"""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="perf-ops-"))
        self.home = Path(tempfile.mkdtemp(prefix="perf-ops-home-"))
        self._saved_dbpath = None
        self.addCleanup(lambda: os.environ.pop("ZCODE_SESSION_DB_PATH", None))
        self.addCleanup(lambda: os.environ.pop("ZUSAGE_WORKBUDDY_DB", None))

    def tearDown(self):
        import shutil
        shutil.rmtree(str(self.dir), ignore_errors=True)
        shutil.rmtree(str(self.home), ignore_errors=True)

    def use_db(self, variant):
        db = fx.build(self.dir / variant.replace(":", "-"), variant)
        self._saved_dbpath = zusage.DB_PATH
        zusage.DB_PATH = db
        os.environ["ZCODE_SESSION_DB_PATH"] = str(db)
        self.addCleanup(setattr, zusage, "DB_PATH", self._saved_dbpath)
        return db

    def ctx(self, host="zcode"):
        return zusage.default_context(host)

    def query(self, op, body, host="zcode"):
        return zusage._perf_query(op, self.ctx(host), body)

    def run_cli(self, db, *args):
        env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP") if k in os.environ}
        env.update(ZCODE_SESSION_DB_PATH=str(db), HOME=str(self.home), USERPROFILE=str(self.home))
        out = subprocess.run([sys.executable, "-B", str(REPO / "zusage.py"), *args], capture_output=True,
                             encoding="utf-8", env=env, stdin=subprocess.DEVNULL, timeout=120)
        return out


class PerfPureMetricTests(unittest.TestCase):
    """指标纯函数（A04 桩区块）对 perf_scenarios.json 的手算期望；合并后同一批断言
    继续钉住 A04 的真实现（P2 冻结 §3：同名同语义）。"""

    def test_weighted_tps_matches_scenario(self):
        case = fx.scenarios()["weighted"]
        rows = [{"eligible": r["eligible"],
                 "output_tokens": r["out"] if r["eligible"] else r["out"],
                 "gen_ms": r["ms"],
                 "ineligible_reason": None if r["eligible"] else "missing_generation_window"}
                for r in case["requests"]]
        got = zusage._perf_weighted_tps(rows)
        want = case["expected"]
        self.assertEqual(got["value"], want["tps"], "Σ输出×1000÷Σ窗口（不是各条 tps 的平均）")
        self.assertEqual(got["eligible"], want["eligible"])
        self.assertEqual(got["total"], want["total"])
        self.assertEqual(got["excluded_by_reason"], want["excluded_by_reason"])
        self.assertEqual((got["unit"], got["n"], got["accuracy"], got["reason"]),
                         ("tok/s", 3, "derived", None))

    def test_weighted_tps_empty_is_unavailable_not_zero(self):
        got = zusage._perf_weighted_tps([{"eligible": False, "output_tokens": 300, "gen_ms": None,
                                          "ineligible_reason": "missing_generation_window"}])
        self.assertIsNone(got["value"])
        self.assertEqual(got["accuracy"], "unavailable")
        self.assertEqual(got["reason"], "no_samples")

    def test_reliability_matches_scenarios(self):
        sc = fx.scenarios()
        got = zusage._perf_reliability({"completed": 8, "error": 1, "cancelled": 1})
        want = sc["reliability"]["expected"]
        self.assertEqual((got["denominator"], got["success"], got["failure"], got["cancel"]),
                         (want["denominator"], want["success"], want["failure"], want["cancel"]))
        got = zusage._perf_reliability(dict(sc["reliability_with_live"],
                                            completed=8, error=1, cancelled=1))
        want = sc["reliability_with_live"]["expected"]
        self.assertEqual((got["denominator"], got["success"], got["excluded"],
                          got["excluded_by_reason"]),
                         (want["denominator"], want["success"], want["excluded"],
                          {"running": 1, "unknown": 1}))
        empty = zusage._perf_reliability({"completed": 0, "error": 0, "cancelled": 0,
                                          "running": 2, "unknown": 1})
        self.assertEqual((empty["denominator"], empty["success"], empty["accuracy"],
                          empty["reason"]), (0, None, "unavailable", "no_known_terminal"))
        self.assertIsNone(got["attempts"], "本宿主只有逻辑请求，attempts 恒 null")

    def test_percentiles_match_nearest_rank_scenarios(self):
        for case in fx.scenarios()["nearest_rank"]:
            pcts = zusage._perf_percentiles(sorted(case["samples"]),
                                            gates={k: 0 for k in ("p10", "p50", "p90", "p95", "p99")})
            for key, want in case["expected"].items():
                if key in pcts:
                    self.assertEqual(pcts[key]["value"], want, (case["samples"], key))
            self.assertEqual(sorted(pcts), ["p10", "p50", "p90", "p95", "p99"])
        # 缺省门槛：p95 需 ≥100、p99 需 ≥500（§2.3）
        small = zusage._perf_percentiles(list(range(30)))
        self.assertIsNone(small["p95"]["value"])
        self.assertEqual(small["p95"]["reason"], "insufficient_samples")
        self.assertEqual(small["p50"]["value"], 14, "最近秩 ceil(30·0.5)=15 → 第 15 个（0 起第 14）")
        empty = zusage._perf_percentiles([])
        self.assertEqual((empty["p50"]["value"], empty["p50"]["reason"], empty["p50"]["n"]),
                         (None, "no_samples", 0))

    def test_metric_shape(self):
        m = zusage._perf_metric(12.5, "tok/s", "derived_token_window", 3, "derived")
        self.assertEqual(m, {"value": 12.5, "unit": "tok/s", "method": "derived_token_window",
                             "n": 3, "accuracy": "derived", "reason": None})


class PerfRequestsTests(EnvCase):
    """requests（P2 冻结 §2.1/§4）：排序、翻页、窗口钉定、条目字段组、coverage。"""

    def test_full_page_sorted_and_envelope_shape(self):
        self.use_db("full")
        env = self.query("requests", {"scope": {"kind": "session", "session_id": fx.SID["a"]}})
        self.assertEqual([k for k in env], ["v", "ok", "op", "query_id", "source_key",
                                            "capability", "coverage", "data", "next_cursor",
                                            "as_of_ms"])
        self.assertIsNone(env["query_id"])
        self.assertEqual([i["id"] for i in env["data"]["items"]],
                         ["w1", "w2", "w3", "p1", "p2", "m1", "live1"], "(started_at, id) 升序")
        self.assertIsNone(env["next_cursor"])
        cov = env["coverage"]
        self.assertEqual((cov["eligible"], cov["total"], cov["truncated"], cov["partial"]), (7, 7, False, False))
        self.assertEqual(cov["excluded_by_reason"], {})
        self.assertEqual(cov["from_ms"], fx.at("a") + 11000)
        self.assertEqual(cov["to_ms"], fx.at("a", 3) + 5000)
        # 首页缺 until：钉在 as_of 并回写 data.window
        self.assertEqual(env["data"]["window"]["until_ms"], env["as_of_ms"])
        self.assertIsNone(env["data"]["window"]["since_ms"])

    def test_item_fields_match_latest_request_group_plus_extras(self):
        self.use_db("full")
        env = self.query("requests", {"scope": {"kind": "session", "session_id": fx.SID["a"]}})
        item = next(i for i in env["data"]["items"] if i["id"] == "w2")
        self.assertEqual(item, {
            "id": "w2", "session_id": fx.SID["a"], "turn_id": "turn_weighted", "is_child": False,
            "source": "main", "started_at": fx.at("a") + 12000,
            "completed_at": fx.at("a") + 15000, "first_token_at": fx.at("a") + 13000,
            "status": "completed", "provider_id": fx.PROVIDER, "model_id": fx.FAST,
            "output_tokens": 1000, "input_tokens": 2000, "reasoning_tokens": 0,
            "ttft_ms": 1000, "e2e_ms": 3000, "gen_ms": 2000, "window_from": "first_token",
            "eligible": True, "ineligible_reason": None, "tps": 500.0,
            "method": "derived_token_window", "accuracy": "derived",
            "retry_count": 0, "error_type": None})
        w3 = next(i for i in env["data"]["items"] if i["id"] == "w3")
        self.assertEqual((w3["eligible"], w3["tps"], w3["method"], w3["first_token_at"]),
                         (True, 30.0, "derived_token_window", None))   # 无首字回退 started 窗

    def test_three_pages_cover_all_rows_exactly_once(self):
        self.use_db("full")
        body = {"scope": {"kind": "session", "session_id": fx.SID["a"]}, "limit": 3}
        seen = []
        env = self.query("requests", dict(body))
        pinned_until = env["data"]["window"]["until_ms"]
        while True:
            self.assertTrue(env["ok"], env)
            seen.extend(i["id"] for i in env["data"]["items"])
            self.assertLessEqual(len(env["data"]["items"]), 3)
            self.assertEqual(env["coverage"]["truncated"], env["next_cursor"] is not None)
            if env["next_cursor"] is None:
                break
            self.assertEqual(env["data"]["window"]["until_ms"], pinned_until,
                             "翻页窗口钉在首页")
            env = self.query("requests", dict(body, cursor=env["next_cursor"]))
        self.assertEqual(seen, ["w1", "w2", "w3", "p1", "p2", "m1", "live1"], "三页翻页不重不漏")

    def test_sort_is_stable_on_same_started_at_by_id(self):
        db = self.use_db("full")
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        st = fx.at("a", 4)
        for rid in ("zeta", "alpha"):
            rw.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                       " query_source, provider_id, model_id, status, started_at, first_token_at,"
                       " completed_at, output_tokens) values (?, 'lr-'||?, ?, 'turn_t4',"
                       " 'main_turn', ?, ?, 'completed', ?, ?, ?, 100)",
                       (rid, rid, fx.SID["a"], fx.PROVIDER, fx.FAST, st, st + 100, st + 1100))
        rw.commit()
        env = self.query("requests", {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                                      "window": {"since_ms": st - 1, "until_ms": st + 60000}})
        self.assertEqual([i["id"] for i in env["data"]["items"]], ["alpha", "zeta"],
                         "同毫秒请求按次级 id 升序，翻页不丢行")

    def test_new_completion_outside_pinned_window_does_not_disturb_paging(self):
        db = self.use_db("full")
        body = {"scope": {"kind": "session", "session_id": fx.SID["a"]}, "limit": 3}
        page1 = self.query("requests", dict(body))
        pinned_until = page1["data"]["window"]["until_ms"]
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        rw.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                   " query_source, provider_id, model_id, status, started_at, first_token_at,"
                   " completed_at, output_tokens) values ('new1', 'lr-new1', ?, 'turn_new',"
                   " 'main_turn', ?, ?, 'completed', ?, ?, ?, 100)",
                   (fx.SID["a"], fx.PROVIDER, fx.FAST, pinned_until + 5000,
                    pinned_until + 5100, pinned_until + 6000))
        rw.commit()
        page2 = self.query("requests", dict(body, cursor=page1["next_cursor"]))
        self.assertTrue(page2["ok"], page2)
        self.assertEqual([i["id"] for i in page2["data"]["items"]], ["p1", "p2", "m1"],
                         "翻页期间新完成、起点在钉定窗口外的请求不会插进结果集")

    def test_row_change_inside_window_expires_cursor(self):
        db = self.use_db("full")
        body = {"scope": {"kind": "session", "session_id": fx.SID["a"]}, "limit": 3}
        page1 = self.query("requests", dict(body))
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        # 翻页前改一行（删除窗口内的行）→ rev＝(COUNT, MAX(completed_at)) 变化 → 过期
        rw.execute("delete from model_usage where id = 'w1'")
        rw.commit()
        with self.assertRaises(zusage.PerfFailure) as caught:
            self.query("requests", dict(body, cursor=page1["next_cursor"]))
        exc = caught.exception
        self.assertEqual((exc.code, exc.reason), ("INVALID_REQUEST", "cursor_expired"))

    def test_caps_advertises_p2_ops(self):
        """caps 的 ops 清单如实广告 P2 查询操作（部署验证抓到：models/trace 可用但 caps 只报 P1 两 op）。
        V4.4.2 起含 recent（§F07 HUD 轻量投影）。"""
        self.use_db("full")
        caps = zusage._perf_caps(self.ctx(None))
        self.assertEqual(caps["ops"], ["caps", "snapshot", "recent", "requests", "history", "trace", "models", "overview", "diagnostics"])

    def test_history_and_models_reject_cursor(self):
        """history／models 不分页（§2.2／§2.3）：带 cursor 一律 INVALID_REQUEST（不静默
        忽略，也不因作用域缺名崩溃——修复批复审抓过 NameError 退出 1 的形状）。"""
        self.use_db("full")
        body = {"scope": {"kind": "session", "session_id": fx.SID["a"]}, "limit": 3}
        page1 = self.query("requests", dict(body))
        for op in ("history", "models"):
            with self.assertRaises(zusage.PerfFailure) as caught:
                self.query(op, {"scope": {"kind": "all"}, "cursor": page1["next_cursor"]})
            exc = caught.exception
            self.assertEqual((exc.code, exc.reason), ("INVALID_REQUEST", None),
                             "%s 带游标：拒收但不带 reason（reason 只属游标族错误）" % op)
            self.assertIn("cursor is not valid", exc.message)
        # 不带 cursor 的同请求照常（回归面）
        self.query("history", {"scope": {"kind": "all"}})
        self.query("models", {"scope": {"kind": "all"}})
        # A08 F4：游标 at 的未来上界——改成远未来的游标拒（cursor_expired），5 分钟偏差内照常
        page2_body = dict(body, cursor=page1["next_cursor"])
        self.query("requests", page2_body)
        import base64 as b64mod
        raw = b64mod.urlsafe_b64decode(page1["next_cursor"] + "==")
        payload = json.loads(raw)
        payload["at"] += 3600_000   # 未来 1 小时
        forged = b64mod.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode().rstrip("=")
        with self.assertRaises(zusage.PerfFailure) as caught:
            self.query("requests", dict(body, cursor=forged))
        self.assertEqual(caught.exception.code, "INVALID_REQUEST")

    def test_filters_models_sources_status(self):
        self.use_db("full")
        env = self.query("requests", {"filter": {"models": [[fx.PROVIDER, fx.FAST]]},
                                      "scope": {"kind": "session", "session_id": fx.SID["a"]},
                                      "limit": 1000})
        self.assertEqual({i["model_id"] for i in env["data"]["items"]}, {fx.FAST})
        env = self.query("requests", {"filter": {"sources": ["aux"]}})
        self.assertEqual(sorted(i["id"] for i in env["data"]["items"]), ["x1", "x2"],
                         "aux＝父会话上非 main_turn 来源（session_title/compact）")
        self.assertTrue(all(i["source"] == "aux" for i in env["data"]["items"]))
        env = self.query("requests", {"filter": {"sources": ["sub"]}})
        self.assertEqual({i["id"] for i in env["data"]["items"]}, {"c1_0", "c1_1", "c2_0", "c2_1"})
        self.assertTrue(all(i["is_child"] for i in env["data"]["items"]))
        env = self.query("requests", {"filter": {"status": ["cancelled"]}})
        self.assertEqual([i["id"] for i in env["data"]["items"]], ["r9"])
        env = self.query("requests", {"filter": {"models": [["p'", "or 1=1 --"]]}})
        self.assertEqual(env["data"]["items"], [], "带引号的模型 id 经参数绑定按字面量匹配，注入无效")

    def test_scope_kinds_turn_and_project(self):
        self.use_db("full")
        env = self.query("requests", {"scope": {"kind": "turn", "session_id": fx.SID["a"],
                                                "turn_id": "turn_parallel"}})
        self.assertEqual([i["id"] for i in env["data"]["items"]], ["p1", "p2"])
        env = self.query("requests", {"scope": {"kind": "project", "project_id": "proj-synthetic"},
                                      "filter": {"sources": ["aux"]}})
        self.assertEqual(sorted(i["id"] for i in env["data"]["items"]), ["x1", "x2"])

    def test_limit_and_tz_clamped(self):
        self.use_db("full")
        env = self.query("requests", {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                                      "limit": 0})
        self.assertEqual(len(env["data"]["items"]), 1, "limit 钳到 1")
        env = self.query("requests", {"scope": {"kind": "all"}, "limit": 9999})
        self.assertLessEqual(len(env["data"]["items"]), 1000, "limit 钳到 1000")
        # 缺省 filter.sources＝全部三类：不带筛选也能看到 aux 行（x1/x2）
        ids = [i["id"] for i in env["data"]["items"]]
        self.assertIn("x1", ids)
        self.assertIn("x2", ids)
        self.assertTrue(all(i["source"] in ("main", "sub", "aux") for i in env["data"]["items"]))


class PerfHistoryTests(EnvCase):
    """history（P2 冻结 §2.2）：本地日分桶、升序、aggregates_only、扫描上限。"""

    def test_buckets_ascending_with_hand_computed_sums(self):
        self.use_db("full")
        env = self.query("history", {"scope": {"kind": "session", "session_id": fx.SID["a"]}})
        buckets = env["data"]["buckets"]
        self.assertEqual([(b["day"], b["window_from"], b["source"]) for b in buckets],
                         [("2025-12-17", "first_token", "main"), ("2025-12-17", "start", "main")],
                         "桶键 (day, provider_id, model_id, window_from, source) 升序——窗口方法按实际选窗："
                         "w3 无首字回退 started 窗，单列 start 桶（2026-12-18 前是 window_from=None 桶；"
                         "12-18 起曾被误标成 first_token 并入首字窗桶，WDA-412）")
        main = buckets[0]
        self.assertEqual(main["requests"], 6)
        self.assertEqual((main["completed"], main["error"], main["cancelled"]), (6, 0, 0))
        self.assertEqual(main["eligible"], 6)
        self.assertEqual(main["output_tokens"], 6300, "只累加 eligible 行（6600 − w3 的 300）")
        self.assertEqual(main["gen_ms"], 54100)   # 64100 − w3 回退窗的 10000
        self.assertEqual(main["weighted_tps"]["value"], 6300 * 1000.0 / 54100)
        self.assertEqual(main["ttft"], {"n": 3, "sum_ms": 2900}, "ttft 只统计 >0 的首字值")
        self.assertEqual(main["retries"], {"with_retries": 0, "known": 6})
        self.assertEqual(main["from_ms"] + zusage._PERF_DAY_MS, main["until_ms"])
        wtps = main["weighted_tps"]
        self.assertEqual(sorted(wtps), ["accuracy", "method", "n", "unit", "value"],
                         "aggregates_only：日级不输出分位与 reason（§2.2 的形状）")
        self.assertEqual((wtps["method"], wtps["accuracy"]), ("derived_token_window", "derived"))
        start = buckets[1]
        self.assertEqual((start["requests"], start["completed"], start["eligible"], start["output_tokens"], start["gen_ms"]),
                         (1, 1, 1, 300, 10000), "start 桶只有 w3：300tok / (30000−20000)ms")
        self.assertEqual(start["weighted_tps"]["value"], 30.0)
        self.assertEqual(start["ttft"], {"n": 0, "sum_ms": 0}, "回退窗行没有首字，ttft 不计")
        self.assertEqual(start["retries"], {"with_retries": 0, "known": 1})
        self.assertEqual(env["data"]["aggregates_only"], True)
        self.assertIsNone(env["next_cursor"])
        self.assertEqual(env["coverage"]["truncated"], False)

    def test_day_boundary_follows_tz_offset(self):
        self.use_db("full")
        env = self.query("history", {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                                     "tz_offset_min": 600})
        buckets = env["data"]["buckets"]
        self.assertTrue(all(b["day"] == "2025-12-18" for b in buckets),
                        "T0=2025-12-17T21:33Z 在 UTC+10h 已是次日")
        self.assertEqual(env["data"]["tz_offset_min"], 600)
        self.assertEqual(buckets[0]["from_ms"],
                         ((T0 + 600 * 60000) // 86400000) * 86400000 - 600 * 60000,
                         "from_ms/until_ms 是本地日的 epoch 界")
        env = self.query("history", {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                                     "tz_offset_min": -840})
        self.assertTrue(all(b["day"] == "2025-12-17" for b in env["data"]["buckets"]))

    def test_two_days_two_buckets_with_hand_split_rows(self):
        db = self.use_db("full")
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        for i, age in enumerate((1, 2)):
            st = T0 - age * 86400000
            rw.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                       " query_source, provider_id, model_id, status, started_at, first_token_at,"
                       " completed_at, output_tokens) values ('old%d', 'lr-old%d', ?, 'turn_old',"
                       " 'main_turn', ?, ?, 'completed', ?, ?, ?, 100)" % (i, i),
                       (fx.SID["a"], fx.PROVIDER, fx.FAST, st, st + 100, st + 1100))
        rw.commit()
        env = self.query("history", {"scope": {"kind": "session", "session_id": fx.SID["a"]}})
        days = [b["day"] for b in env["data"]["buckets"]]
        self.assertEqual(len(set(days)), 3, "三个本地日各成一桶")
        self.assertEqual(days, sorted(days), "桶按日升序")
        old = [b for b in env["data"]["buckets"] if b["day"] == days[0]][0]
        self.assertEqual((old["requests"], old["eligible"], old["output_tokens"]), (1, 1, 100))

    def test_scan_cap_sets_truncated(self):
        self.use_db("scale:20050")
        # 夹具按 20050 行手算：生产默认已是 12 万（覆盖 30 天），机制测试把常数钉回 20000
        saved = zusage._PERF_HIST_SCAN_MAX
        zusage._PERF_HIST_SCAN_MAX = 20000
        self.addCleanup(setattr, zusage, "_PERF_HIST_SCAN_MAX", saved)
        env = self.query("history", {"scope": {"kind": "session", "session_id": fx.SID["scale"]}})
        self.assertTrue(env["coverage"]["truncated"], "扫描触顶 20000 行")
        self.assertEqual(env["coverage"]["total"], 20000)
        self.assertLessEqual(sum(b["requests"] for b in env["data"]["buckets"]), 20000)


class PerfModelsTests(EnvCase):
    """models（P2 冻结 §2.3）：可比组聚合、分位门槛、可靠性、retry_ratio、组上限。"""

    def test_ttft_gradient_group_matches_scenario(self):
        self.use_db("full")
        env = self.query("models", {"scope": {"kind": "session", "session_id": fx.SID["ttft"]}})
        self.assertEqual(len(env["data"]["groups"]), 1)
        g = env["data"]["groups"][0]
        self.assertEqual((g["provider_id"], g["model_id"], g["window_from"], g["source"]),
                         (fx.PROVIDER, fx.FAST, "first_token", "main"))
        self.assertEqual(g["n"], 30)
        self.assertEqual(g["tps"]["weighted"]["value"], 100.0)
        self.assertEqual((g["tps"]["p10"]["value"], g["tps"]["p50"]["value"], g["tps"]["p90"]["value"]),
                         (100.0, 100.0, 100.0))
        self.assertEqual((g["tps"]["p95"]["value"], g["tps"]["p99"]["value"]), (None, None))
        self.assertEqual(g["tps"]["p95"]["reason"], "insufficient_samples")
        # perf_scenarios.json 的 ttft_gradient：p50 2400、p90 3600、p95 不足门槛
        want = fx.scenarios()["ttft_gradient"]["expected"]
        self.assertEqual(g["ttft_ms"]["p50"]["value"], want["p50"])
        self.assertEqual(g["ttft_ms"]["p90"]["value"], want["p90"])
        self.assertIsNone(g["ttft_ms"]["p95"]["value"])
        self.assertEqual(g["ttft_ms"]["p95"]["reason"], want["p95_reason"])
        self.assertTrue(all(m["unit"] == "ms" for m in g["ttft_ms"].values()))
        self.assertTrue(all(m["unit"] == "tok/s" for m in g["tps"].values()))
        self.assertEqual(g["reliability"]["success"], 1.0)
        self.assertEqual((g["retry_ratio"]["value"], g["retry_ratio"]["unit"],
                          g["retry_ratio"]["known"], g["retry_ratio"]["with_retries"],
                          g["retry_ratio"]["unknown"], g["retry_ratio"]["reason"]),
                         (0.0, "ratio", 30, 0, 0, None))

    def test_reliability_and_e2e_use_all_terminal_rows(self):
        self.use_db("full")
        env = self.query("models", {"scope": {"kind": "session", "session_id": fx.SID["b"]}})
        g = next(g for g in env["data"]["groups"] if g["window_from"] == "first_token")
        want = fx.scenarios()["reliability"]["expected"]
        self.assertEqual((g["reliability"]["success"], g["reliability"]["failure"],
                          g["reliability"]["cancel"]),
                         (want["success"], want["failure"], want["cancel"]),
                         "可靠性按组内全部终态行（8 成功/1 失败/1 取消），取消不计失败")
        self.assertEqual(g["n"], 8, "r8 无输出、r9 取消：不进 eligible")
        self.assertEqual(g["coverage"]["excluded_by_reason"], {"no_output": 1, "not_completed": 1})
        # e2e 取全部终态行：r0..r7=11000、r8=5000、r9=3000 → 最近秩 P50=11000
        self.assertEqual(g["e2e_ms"]["p50"]["value"], 11000)
        self.assertIsNone(g["tps"]["p50"]["value"], "eligible 只有 8 个：p50 门槛 n≥10 不足")
        self.assertEqual(g["tps"]["p50"]["reason"], "insufficient_samples")

    def test_small_group_insufficient_gates(self):
        self.use_db("full")
        env = self.query("models", {"scope": {"kind": "session", "session_id": fx.SID["a"]}})
        g = next(g for g in env["data"]["groups"] if g["window_from"] == "first_token")
        # WDA-412：w3 无首字回退 started 窗后单列 start 组，首字窗组只剩 w1/w2/p1/p2/m1/live1
        self.assertEqual(g["n"], 6)
        self.assertEqual(g["tps"]["p50"]["reason"], "insufficient_samples", "p50 需 n≥10")
        self.assertIsNone(g["tps"]["p50"]["value"])
        self.assertEqual(g["tps"]["weighted"]["value"], 6300 * 1000.0 / 54100,
                         "加权不受分位门槛限制（Σout=6300，Σgen=10000+2000+15000+15000+8000+4100）")
        self.assertEqual(g["ttft_ms"]["p50"]["reason"], "insufficient_samples")
        # start 组只有 w3：300tok / (30000−20000)ms → 加权 30.0；n=1 远不足任何分位门槛
        s = next(g for g in env["data"]["groups"] if g["window_from"] == "start")
        self.assertEqual((s["provider_id"], s["model_id"], s["source"]),
                         (fx.PROVIDER, fx.FAST, "main"))
        self.assertEqual(s["n"], 1)
        self.assertEqual(s["tps"]["weighted"]["value"], 30.0)
        self.assertEqual(s["tps"]["p50"]["reason"], "insufficient_samples")
        self.assertEqual(s["ttft_ms"]["p50"]["reason"], "no_samples",
                         "回退窗行没有首字，ttft 样本为空（0 样本→no_samples，n<10→insufficient_samples）")

    def test_mixed_variant_two_model_groups_sorted(self):
        self.use_db("mixed")
        env = self.query("models", {"scope": {"kind": "session", "session_id": fx.SID["mix"]}})
        groups = env["data"]["groups"]
        self.assertEqual([g["model_id"] for g in groups], sorted(g["model_id"] for g in groups))
        # WDA-412 后 mx0（无首字回退 started 窗）单列 Mix-A 的 start 组：组键
        # (provider_id, model_id, window_from, source) 升序 → 三个组
        self.assertEqual([(g["model_id"], g["window_from"]) for g in groups],
                         [(fx.MIX_A, "first_token"), (fx.MIX_A, "start"),
                          (fx.MIX_B, "first_token")])
        by_group = {(g["model_id"], g["window_from"]): g for g in groups}
        # Mix-A 首字窗：10 条 eligible（mx1..5、mx10..14，tps=100+2.5i）；Mix-B：4 条（mx6..9）
        a, b = by_group[(fx.MIX_A, "first_token")], by_group[(fx.MIX_B, "first_token")]
        self.assertEqual((a["n"], b["n"]), (10, 4))
        self.assertEqual(a["tps"]["p50"]["value"], sorted(
            [100.0 + 2.5 * i for i in (1, 2, 3, 4, 5, 10, 11, 12, 13, 14)])[4],
            "最近秩 P50＝第 ceil(10·0.5)=5 个（未取整的原始 tps）")
        self.assertEqual(b["tps"]["p50"]["reason"], "insufficient_samples")
        # start 组只有 mx0：100tok / 5s → 加权 20.0；n=1 不出分位
        s = by_group[(fx.MIX_A, "start")]
        self.assertEqual(s["n"], 1)
        self.assertEqual(s["tps"]["weighted"]["value"], 20.0)
        self.assertEqual(s["tps"]["p50"]["reason"], "insufficient_samples")

    def test_group_cap_sixty_four(self):
        db = self.use_db("empty")
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        rw.execute("insert into session (id, project_id, slug, directory, title, version,"
                   " time_created, time_updated) values ('sess_groups', 'p', 'sess-groups',"
                   " '/d', 't', 'v', ?, ?)", (T0, T0 + 1000))
        st = T0
        for i in range(66):
            rw.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                       " query_source, provider_id, model_id, status, started_at, first_token_at,"
                       " completed_at, output_tokens) values ('g%02d', 'lr-g%02d', 'sess_groups',"
                       " 'turn_g', 'main_turn', 'p', 'm%02d', 'completed', ?, ?, ?, 100)"
                       % (i, i, i), (st + i, st + i + 1, st + 1000 + i))
        rw.commit()
        env = self.query("models", {"scope": {"kind": "session", "session_id": "sess_groups"}})
        self.assertEqual(len(env["data"]["groups"]), 64, "组数上限 64，只留排序后的前 64 组")
        self.assertTrue(env["data"]["truncated"])
        self.assertEqual([g["model_id"] for g in env["data"]["groups"]],
                         ["m%02d" % i for i in range(64)])


class PerfTraceTests(EnvCase):
    """trace（P2 冻结 §2.4）：跨度形状、容器、排除词表、clipped、翻页、降级。"""

    def span_index(self, env):
        return {s["id"]: s for s in env["data"]["spans"]}

    def test_full_trace_spans_containers_and_sorting(self):
        db = self.use_db("full")
        env = self.query("trace", {"scope": {"kind": "session", "session_id": fx.SID["a"]}})
        idx = self.span_index(env)
        self.assertEqual(len(env["data"]["spans"]), 19, "10 请求跨度 + 3 轮容器 + 4 工具 + 2 子代理")
        self.assertEqual(sorted(s["kind"] for s in env["data"]["spans"]),
                         sorted(["agent"] * 2 + ["request"] * 10 + ["tool"] * 4 + ["turn"] * 3))
        # 请求的双叶子跨度：waiting 仅当首字晚于开始；generation 挂 §2.1 条目
        w1w = idx["req:w1:waiting"]
        self.assertEqual((w1w["category"], w1w["leaf"], w1w["start"], w1w["end"],
                          w1w["parent_id"], w1w["tool_class"]),
                         ("waiting", True, fx.at("a"), fx.at("a") + 1000, "turn:turn_weighted", None))
        w1g = idx["req:w1:generation"]
        self.assertEqual((w1g["start"], w1g["end"]), (fx.at("a") + 1000, fx.at("a") + 11000))
        self.assertEqual(w1g["request"]["id"], "w1")
        self.assertEqual(w1g["request"]["tps"], 100.0)
        self.assertNotIn("request", w1w, "request 字段只挂在 generation 跨度上")
        # 首字即开始的行没有 waiting 跨度（p1/p2/m1）
        self.assertNotIn("req:p1:waiting", idx)
        # 轮容器 leaf:false；turn_live 没有轮表行 → 不造容器，其请求与工具 parent 为 null
        self.assertFalse(idx["turn:turn_mixed"]["leaf"])
        self.assertEqual(idx["turn:turn_mixed"]["status"], "completed")
        self.assertIsNone(idx["req:live1:waiting"]["parent_id"])
        self.assertIsNone(idx["tool:tl-live"]["parent_id"])
        # 工具跨度：未完成的行 end:null、partial
        live = idx["tool:tl-live"]
        self.assertIsNone(live["end"])
        self.assertEqual(live["tool_class"], "file")
        self.assertEqual(env["coverage"]["excluded_by_reason"]["missing_endpoint"], 1)
        self.assertTrue(env["coverage"]["partial"])
        # 子代理容器：起止＝该子会话请求行的最早开始／最晚完成；带 child_session_id
        c1 = idx["agent:" + fx.SID["c1"]]
        self.assertEqual((c1["start"], c1["end"]),
                         (fx.at("a", 1) + 1000, fx.at("a", 1) + 1000 + 5000 + 4800))
        self.assertEqual(c1["child_session_id"], fx.SID["c1"])
        self.assertFalse(c1["leaf"])
        self.assertNotIn("child_session_id", w1g)
        # 排序 (start, id) 升序；start 为 null 的跨度（无行的子代理）垫底
        starts = [s["start"] for s in env["data"]["spans"]]
        self.assertEqual(starts, sorted(starts, key=lambda v: (v is not None, v or 0)))
        # 无行子代理才有 null 起点：造一个（子会话没有请求行）
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        rw.execute("insert into session (id, project_id, slug, directory, title, version,"
                   " time_created, time_updated, parent_id) values ('sess_empty_kid', 'p',"
                   " 'sess-empty-kid', '/d', 't', 'v', ?, ?, ?)", (T0, T0 + 1000, fx.SID["a"]))
        rw.commit()
        env2 = self.query("trace", {"scope": {"kind": "session", "session_id": fx.SID["a"]}})
        self.assertIsNone(env2["data"]["spans"][-1]["start"], "null 起点排最后")
        self.assertEqual(env2["data"]["spans"][-1]["child_session_id"], "sess_empty_kid")
        self.assertTrue(env2["coverage"]["partial"])
        self.assertEqual(env2["data"]["root"]["session_id"], fx.SID["a"])
        self.assertEqual(env2["data"]["root"]["started_at"], fx.at("a"))

    def test_trace_window_filters_and_clips(self):
        self.use_db("full")
        base = fx.at("a", 2)
        env = self.query("trace", {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                                   "window": {"since_ms": base - 3600000, "until_ms": base + 3600000}})
        ids = {s["id"] for s in env["data"]["spans"]}
        self.assertIn("req:m1:generation", ids)
        self.assertIn("turn:turn_mixed", ids)
        self.assertIn("tool:tl-m1", ids)
        self.assertNotIn("turn:turn_weighted", ids, "整段在窗口外的轮容器进 excluded_by_reason")
        self.assertEqual(env["coverage"]["excluded_by_reason"]["outside_wall"] > 0, True)
        # 跨窗界的行不漏：p2 的生成窗口起点恰在 since 上（hour1 起点 = since）
        base1 = fx.at("a", 1)
        env2 = self.query("trace", {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                                    "window": {"since_ms": base1 + 1, "until_ms": base1 + 600000}})
        idx = self.span_index(env2)
        p2g = idx["req:p2:generation"]
        self.assertEqual((p2g["start"], p2g["clipped"]), (base1 + 5000, False))
        env3 = self.query("trace", {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                                    "window": {"since_ms": base1 + 6000, "until_ms": base1 + 600000}})
        p1g = self.span_index(env3)["req:p1:generation"]
        self.assertTrue(p1g["clipped"], "跨度部分越出下界 → clipped:true（P3 按窗口裁剪）")
        self.assertEqual(env3["coverage"]["excluded_by_reason"]["outside_wall"] >= 1, True)

    def test_trace_paging_covers_all_spans(self):
        self.use_db("full")
        body = {"scope": {"kind": "session", "session_id": fx.SID["a"]}, "limit": 5}
        seen = []
        env = self.query("trace", dict(body))
        while True:
            self.assertTrue(env["ok"], env)
            seen.extend(s["id"] for s in env["data"]["spans"])
            if env["next_cursor"] is None:
                break
            env = self.query("trace", dict(body, cursor=env["next_cursor"]))
        self.assertEqual(len(seen), 19, "分页不重不漏")
        self.assertEqual(len(seen), len(set(seen)))

    def test_trace_without_turn_table_degrades(self):
        db = self.use_db("full")
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        rw.execute("drop table turn_usage")
        rw.commit()
        env = self.query("trace", {"scope": {"kind": "session", "session_id": fx.SID["a"]}})
        kinds = {s["kind"] for s in env["data"]["spans"]}
        self.assertEqual(kinds, {"request", "tool", "agent"},
                         "轮表缺 → 不出轮容器；请求与工具（含子代理容器）照常")
        self.assertTrue(all(s["parent_id"] is None for s in env["data"]["spans"]),
                         "没有轮容器可挂，parent 一律 null")
        self.assertTrue(env["coverage"]["partial"])

    def test_trace_exclusion_vocabulary(self):
        db = self.use_db("full")
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        st = fx.at("a", 4)
        rows = [
            ("neg1", st, st - 1, "negative"),        # completed < started → inverted
            ("nan1", st, None, "missing"),           # 未完成 → 缺端点（工具行照常进 spans）
        ]
        for rid, s, c, _tag in rows:
            rw.execute("insert into tool_usage (id, session_id, turn_id, tool_call_id, tool_name,"
                       " status, started_at, completed_at) values (?, ?, 'turn_x', 'tc-'||?,"
                       " 'Bash', 'completed', ?, ?)", (rid, fx.SID["a"], rid, s, c))
        rw.execute("insert into tool_usage (id, session_id, turn_id, tool_call_id, tool_name,"
                   " status, started_at, completed_at) values ('sentinel', ?, 'turn_x',"
                   " 'tc-sentinel', 'Bash', 'running', -1, -1)", (fx.SID["a"],))
        rw.commit()
        env = self.query("trace", {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                                   "window": {"since_ms": st - 1000, "until_ms": st + 60000}})
        cov = env["coverage"]["excluded_by_reason"]
        self.assertEqual(cov["inverted_span"], 1, "end<start 不进 spans")
        self.assertEqual(cov["negative_span"], 1, "-1 哨兵不进 spans")
        self.assertEqual(cov["missing_endpoint"], 2, "未完成工具 end:null 计缺端点但照常进 spans")
        idx = self.span_index(env)
        self.assertIn("tool:nan1", idx)
        self.assertIsNone(idx["tool:nan1"]["end"])
        self.assertNotIn("tool:sentinel", idx)
        self.assertNotIn("tool:neg1", idx)
        self.assertTrue(env["coverage"]["partial"])

    def test_trace_requires_session_scope(self):
        self.use_db("full")
        with self.assertRaises(zusage.PerfFailure) as caught:
            self.query("trace", {"scope": {"kind": "all"}})
        self.assertEqual(caught.exception.code, "INVALID_REQUEST")

    def test_trace_tool_class_filter(self):
        self.use_db("full")
        env = self.query("trace", {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                                   "filter": {"tool_classes": ["terminal"]}})
        tools = [s for s in env["data"]["spans"] if s["kind"] == "tool"]
        self.assertTrue(tools)
        self.assertTrue(all(s["tool_class"] == "terminal" for s in tools))
        self.assertNotIn("tool:tl-live", {s["id"] for s in tools}, "Read 行被类别筛掉")


class PerfCursorValidationTests(EnvCase):
    """游标校验（P2 冻结 §4 的顺序）与跨源不互认（§8）。"""

    def page1(self, body=None):
        body = dict({"scope": {"kind": "session", "session_id": fx.SID["a"]}, "limit": 2}, **(body or {}))
        env = self.query("requests", body)
        self.assertTrue(env["ok"], env)
        return env, body

    def test_garbage_cursor_is_cursor_invalid(self):
        self.use_db("full")
        for token in ("!!!not-base64!!!", "YWJj", ""):
            if token == "":
                continue
            with self.subTest(token=token):
                with self.assertRaises(zusage.PerfFailure) as caught:
                    self.query("requests", {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                                            "cursor": token})
                exc = caught.exception
                self.assertEqual((exc.code, exc.reason), ("INVALID_REQUEST", "cursor_invalid"))

    def test_op_and_tz_and_filter_mismatch_is_scope_mismatch(self):
        self.use_db("full")
        env, body = self.page1()
        with self.assertRaises(zusage.PerfFailure) as caught:
            self.query("trace", dict({"scope": {"kind": "session", "session_id": fx.SID["a"]},
                                      "limit": 2}, cursor=env["next_cursor"]))
        self.assertEqual(caught.exception.reason, "cursor_scope_mismatch", "op 不一致")
        with self.assertRaises(zusage.PerfFailure) as caught:
            self.query("requests", dict(body, cursor=env["next_cursor"], tz_offset_min=60))
        self.assertEqual(caught.exception.reason, "cursor_scope_mismatch", "tz 不一致")
        with self.assertRaises(zusage.PerfFailure) as caught:
            self.query("requests", {"scope": body["scope"], "limit": 2,
                                    "filter": {"sources": ["main"]},
                                    "cursor": env["next_cursor"]})
        self.assertEqual(caught.exception.reason, "cursor_scope_mismatch", "filter 不一致")

    def test_old_cursor_is_expired_by_age(self):
        self.use_db("full")
        env, body = self.page1()
        token = env["next_cursor"]
        pad = "=" * (-len(token) % 4)
        payload = json.loads(__import__("base64").urlsafe_b64decode(token + pad))
        payload["at"] -= zusage._PERF_CURSOR_TTL_MS + 1
        aged = __import__("base64").urlsafe_b64encode(
            json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()).decode().rstrip("=")
        with self.assertRaises(zusage.PerfFailure) as caught:
            self.query("requests", dict(body, cursor=aged))
        self.assertEqual((caught.exception.code, caught.exception.reason),
                         ("INVALID_REQUEST", "cursor_expired"), "年龄 >30 分钟")

    def test_tool_session_scope_mismatch_between_sources(self):
        db_a = self.use_db("full")
        env, body = self.page1()
        dir_b = self.dir / "second-home"
        db_b = fx.build(dir_b, "full")
        saved = zusage.DB_PATH
        zusage.DB_PATH = db_b
        os.environ["ZCODE_SESSION_DB_PATH"] = str(db_b)
        try:
            # 同一个 session id、不同的库文件：source_key 不同 → 游标不互认，结果互不影响
            env_b = self.query("requests", body)
            self.assertTrue(env_b["ok"])
            self.assertNotEqual(env["source_key"], env_b["source_key"], "两个数据源身份不同")
            self.assertEqual([i["id"] for i in env_b["data"]["items"]],
                             [i["id"] for i in env["data"]["items"]], "同 id 数据互不串")
            with self.assertRaises(zusage.PerfFailure) as caught:
                self.query("requests", dict(body, cursor=env["next_cursor"]))
            self.assertEqual((caught.exception.code, caught.exception.reason),
                             ("INVALID_REQUEST", "cursor_scope_mismatch"), "A 库的游标查 B 库被拒")
        finally:
            zusage.DB_PATH = saved
            os.environ["ZCODE_SESSION_DB_PATH"] = str(db_a)
        # 回到 A 库：游标仍然有效（不因访问过 B 库而失效）
        env2 = self.query("requests", dict(body, cursor=env["next_cursor"]))
        self.assertTrue(env2["ok"])


class PerfOptionValidationTests(EnvCase):
    """逐层白名单与未知枚举（P2 冻结 §1；未知键/未知值一律 INVALID_REQUEST）。"""

    def test_unknown_keys_rejected_at_every_layer(self):
        self.use_db("full")
        cases = [
            {"bogus": 1},
            {"scope": {"kind": "session", "session_id": fx.SID["a"], "bogus": 1}},
            {"filter": {"bogus": 1}},
            {"window": {"since_ms": 0, "bogus": 1}},
        ]
        for body in cases:
            with self.subTest(body=body):
                with self.assertRaises(zusage.PerfFailure) as caught:
                    self.query("requests", body)
                self.assertEqual(caught.exception.code, "INVALID_REQUEST")

    def test_unknown_enum_values_rejected(self):
        self.use_db("full")
        cases = [
            {"scope": {"kind": "galaxy"}},
            {"filter": {"sources": ["bogus"]}},
            {"filter": {"status": ["running"]}},
            {"filter": {"tool_classes": ["magic"]}},
            {"filter": {"models": [["p"]]}},
            {"filter": {"models": [["p", 3]]}},
            {"scope": {"kind": "session"}},
            {"scope": {"kind": "session", "session_id": fx.SID["a"], "turn_id": "t"}},
            {"scope": {"kind": "all", "session_id": fx.SID["a"]}},
            {"scope": {"kind": "session", "session_id": "remote:ssh:x"}},
            {"scope": {"kind": "session", "session_id": "sess_a b"}},
            {"scope": {"kind": "turn", "session_id": fx.SID["a"], "turn_id": "bad id!"}},
            {"window": {"since_ms": 5, "until_ms": 5}},
            {"window": {"since_ms": "5"}},
            {"limit": True},
            {"query_id": "bad id"},
            {"schema_version": 2},
        ]
        for body in cases:
            with self.subTest(body=body):
                with self.assertRaises(zusage.PerfFailure) as caught:
                    self.query("requests", body)
                self.assertEqual(caught.exception.code, "INVALID_REQUEST", body)
        # 合法形状不误伤
        ok = self.query("requests", {"scope": {"kind": "turn", "session_id": fx.SID["a"],
                                               "turn_id": "turn_a:b.c@d-e"},
                                     "filter": {"tool_classes": ["file", "other"],
                                                "status": ["completed", "error"]},
                                     "query_id": "q-1:2", "schema_version": 1})
        self.assertTrue(ok["ok"])
        self.assertEqual(ok["query_id"], "q-1:2")


class PerfStrictReaderTests(EnvCase):
    """T10：无普通连接回退、坏库、忙锁、缺列、参数绑定。"""

    def test_new_ops_never_fall_back_to_legacy_open_ro(self):
        db = self.use_db("full")

        def _boom(*args, **kwargs):
            raise AssertionError("新操作不得走带回退的 legacy _open_ro")

        saved = zusage._open_ro
        zusage._open_ro = _boom
        try:
            for op in ("requests", "history", "trace", "models"):
                env = self.query(op, {"scope": {"kind": "session", "session_id": fx.SID["a"]}})
                self.assertTrue(env["ok"], (op, env))
        finally:
            zusage._open_ro = saved
        self.assertIsInstance(db.read_bytes()[:4], bytes)

    def test_busy_lock_retries_once_then_source_unavailable(self):
        db = self.use_db("full")
        calls = {"n": 0}
        real_query = zusage._perf_query

        def flaky(op, context, body):
            calls["n"] += 1
            if calls["n"] == 1:
                raise sqlite3.OperationalError("database is locked")
            return real_query(op, context, body)

        zusage._perf_query = flaky
        try:
            out = io.StringIO()
            with redirect_stdout(out):
                code = zusage._perf_cli(["requests", json.dumps(
                    {"scope": {"kind": "session", "session_id": fx.SID["a"]}})])
        finally:
            zusage._perf_query = real_query
        self.assertEqual((code, calls["n"]), (0, 2), "忙锁整体重试一次")
        self.assertTrue(json.loads(out.getvalue())["ok"])

        def always(op, context, body):
            raise sqlite3.OperationalError("database is locked")

        zusage._perf_query = always
        try:
            out = io.StringIO()
            with redirect_stdout(out):
                code = zusage._perf_cli(["requests", "{}"])
        finally:
            zusage._perf_query = real_query
        self.assertEqual(code, 2)
        envelope = json.loads(out.getvalue())
        self.assertEqual(envelope["error"]["code"], "SOURCE_UNAVAILABLE")

    def test_real_exclusive_lock_fails_closed_quickly(self):
        """真实忙锁：WAL 下读写不互斥，先切回 rollback 日志再 BEGIN EXCLUSIVE，读连接
        才会被挡；busy_timeout 缩到 30ms 验证「等一轮 + 整体重试一次」后回
        SOURCE_UNAVAILABLE 而不是挂死或回落普通连接。"""
        db = self.use_db("full")
        holder = sqlite3.connect(str(db), timeout=0.1)
        self.addCleanup(holder.close)
        holder.execute("PRAGMA journal_mode=DELETE")
        holder.execute("BEGIN EXCLUSIVE")
        saved = zusage._PERF_BUSY_TIMEOUT_MS
        zusage._PERF_BUSY_TIMEOUT_MS = 30
        try:
            started = time.time()
            out = io.StringIO()
            with redirect_stdout(out):
                code = zusage._perf_cli(["requests", json.dumps(
                    {"scope": {"kind": "session", "session_id": fx.SID["a"]}})])
            elapsed = time.time() - started
        finally:
            zusage._PERF_BUSY_TIMEOUT_MS = saved
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(out.getvalue())["error"]["code"], "SOURCE_UNAVAILABLE")
        self.assertLess(elapsed, 10, "忙锁在 busy_timeout×2 内失败，不挂死")

    def test_busy_budget_bounds_the_open_phase(self):
        """忙锁预算要管住「打开」阶段：严格打开的探测查询同样吃忙锁。预算调短到 30ms 后，
        「等一轮 + 整体重试一次」必须在 2 秒内以 SOURCE_UNAVAILABLE 收场——不能每次尝试都先在
        探测上等满连接级超时（实测约 4.7 秒一次、合计约 9.6 秒，只比上一条用例的 <10 秒上界低一点）。"""
        db = self.use_db("full")
        holder = sqlite3.connect(str(db), timeout=0.1)
        self.addCleanup(holder.close)
        holder.execute("PRAGMA journal_mode=DELETE")
        holder.execute("BEGIN EXCLUSIVE")
        saved = zusage._PERF_BUSY_TIMEOUT_MS
        zusage._PERF_BUSY_TIMEOUT_MS = 30
        try:
            started = time.time()
            out = io.StringIO()
            with redirect_stdout(out):
                code = zusage._perf_cli(["requests", json.dumps(
                    {"scope": {"kind": "session", "session_id": fx.SID["a"]}})])
            elapsed = time.time() - started
        finally:
            zusage._PERF_BUSY_TIMEOUT_MS = saved
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(out.getvalue())["error"]["code"], "SOURCE_UNAVAILABLE")
        self.assertLess(elapsed, 2, "预算必须覆盖打开阶段：忙锁在预算×重试次数内失败，不先等满连接超时")

    def test_open_phase_budget_is_capped_at_the_legacy_connect_timeout(self):
        """打开阶段的预算封顶在既有的 3 秒：缺省 5 秒预算下连接参数与修复前一致（生产行为不变），
        调短的预算才前移到建连；没有调用方指定时保持原样；负预算钳到 0、0 就是 0（防御：今天的调用方
        只传常量）。封顶必须只管打开阶段——探测查询那一刻连接上的忙等上限同样不得超过 3 秒，不管它是经
        建连参数还是经别的通道落下去的。"""
        db = self.use_db("full")
        seen = []
        at_probe = []
        real_connect = zusage.sqlite3.connect
        probe = "select 1 from model_usage limit 1"

        def spy(*args, **kwargs):
            seen.append(kwargs.get("timeout"))
            con = real_connect(*args, **kwargs)
            real_execute = con.execute

            def execute(sql, *a, **kw):
                if sql == probe:
                    at_probe.append(real_execute("PRAGMA busy_timeout").fetchone()[0])
                return real_execute(sql, *a, **kw)
            con.execute = execute
            return con
        zusage.sqlite3.connect = spy
        self.addCleanup(setattr, zusage.sqlite3, "connect", real_connect)
        token = None
        self.addCleanup(lambda: token is not None and zusage._STRICT_OPEN_BUSY_MS.reset(token))
        con = zusage._open_ro_strict(db, probe)
        con.close()
        token = zusage._STRICT_OPEN_BUSY_MS.set(5000)
        con = zusage._open_ro_strict(db, probe)
        con.close()
        zusage._STRICT_OPEN_BUSY_MS.set(30)
        con = zusage._open_ro_strict(db, probe)
        self.assertEqual(con.execute("PRAGMA busy_timeout").fetchone()[0], 30, "调短的预算在建连后立即下发")
        con.close()
        for budget in (0, -1):
            zusage._STRICT_OPEN_BUSY_MS.set(budget)
            con = zusage._open_ro_strict(db, probe)
            con.close()
        self.assertEqual(seen, [3, 3.0, 0.03, 0.0, 0.0],
                         "连接级超时：未指定＝原样、5 秒预算＝封顶 3 秒、30ms＝前移生效、0＝0、负预算＝钳到 0")
        self.assertEqual(at_probe, [3000, 3000, 30, 0, 0],
                         "探测那一刻的忙等上限：5 秒预算不得超过打开阶段的 3 秒封顶（不管经哪条通道落地）")

    def test_open_phase_cap_does_not_clip_the_post_open_budget(self):
        """3 秒封顶只管「打开」阶段：打开之后对整条连接下发的仍是完整预算（缺省 5 秒就是 5 秒）。
        把封顶漏到打开之后的回归（缺省预算下短锁等待从 5 秒缩到 3 秒）此前没有任何用例拦截。"""
        self.use_db("full")
        for budget in (5000, 30000):
            saved = zusage._PERF_BUSY_TIMEOUT_MS
            zusage._PERF_BUSY_TIMEOUT_MS = budget
            try:
                session = zusage._perf_query_session(self.ctx())
            finally:
                zusage._PERF_BUSY_TIMEOUT_MS = saved
            try:
                self.assertEqual(session._con.execute("PRAGMA busy_timeout").fetchone()[0], budget,
                                 "打开之后的 busy_timeout 必须是完整预算，不受打开阶段 3 秒封顶影响")
            finally:
                session.close()

    def test_busy_budget_is_reset_when_the_open_raises(self):
        """打开会话抛错时预算也必须复位（finally 里 reset）。这条断言靠别的用例间接看不住：会让打开抛错的
        用例不止一处、用的预算也不一样（30ms 的忙锁用例泄漏的是 30），只是整份文件按方法名排序跑时，抛错时
        的预算值会被后面的用例（缺列用例末尾那段整表缺失）覆盖回缺省的 5000——把 reset 挪出 finally 再拿掉
        这条用例，整份文件照样全绿（只跑「忙锁预算」和「封顶」这两条才会红）。所以在这里打桩让打开抛错，
        直接断言复位本身。"""
        saved_open = zusage._perf_open

        def boom(context):
            raise sqlite3.OperationalError("database is locked")
        zusage._perf_open = boom
        self.addCleanup(setattr, zusage, "_perf_open", saved_open)
        self.assertIsNone(zusage._STRICT_OPEN_BUSY_MS.get(), "前提：进入本用例时没有残留的预算")
        with self.assertRaises(sqlite3.OperationalError):
            zusage._perf_query_session(object())
        self.assertIsNone(zusage._STRICT_OPEN_BUSY_MS.get(), "打开抛错后预算必须复位，不能泄漏给后续的严格打开")

    def test_missing_required_column_is_unsupported(self):
        def rebuild_without(gone):
            db = fx.build(self.dir / ("nocol-%s" % (gone or "table")), "full")
            con = sqlite3.connect(str(db))
            if gone is not None:
                keep = [r[1] for r in con.execute("PRAGMA table_info(model_usage)") if r[1] != gone]
                con.execute("create table model_usage_new as select %s from model_usage" % ", ".join(keep))
                con.execute("drop table model_usage")
                con.execute("alter table model_usage_new rename to model_usage")
            else:
                con.execute("drop table model_usage")
            con.commit()
            con.close()
            return db

        def use_db_path(db):
            self._saved_dbpath = getattr(self, "_saved_dbpath", None) or zusage.DB_PATH
            zusage.DB_PATH = db
            os.environ["ZCODE_SESSION_DB_PATH"] = str(db)
            self.addCleanup(setattr, zusage, "DB_PATH", self._saved_dbpath)

        def cli_code(args):
            out = io.StringIO()
            with redirect_stdout(out):
                code = zusage._perf_cli(list(args))
            return code, json.loads(out.getvalue())

        for gone in ("first_token_at", "started_at", "completed_at", "model_id", "reasoning_tokens"):
            with self.subTest(missing=gone):
                use_db_path(rebuild_without(gone))
                code, envelope = cli_code(["requests", "{}"])
                self.assertEqual((code, envelope["error"]["code"]), (2, "UNSUPPORTED"))
        use_db_path(rebuild_without(None))
        for op in ("requests", "history", "trace", "models"):
            with self.subTest(op=op):
                code, envelope = cli_code([op, "{}"])
                self.assertEqual((code, envelope["error"]["code"]), (2, "SOURCE_UNAVAILABLE"),
                                 "整表缺失在严格 reader 的探测就过不去")

    def test_legacy_schema_degrades_optional_columns(self):
        self.use_db("legacy_schema")
        env = self.query("requests", {"scope": {"kind": "session", "session_id": fx.SID["hist"]}})
        self.assertTrue(env["ok"], env)
        items = {i["id"]: i for i in env["data"]["items"]}
        self.assertEqual(set(items), {"h1", "h2"}, "NULL 来源的历史主请求也算 main")
        self.assertIsNone(items["h1"]["error_type"], "error_type 列缺席 → null")
        self.assertEqual(items["h1"]["source"], "main")
        self.assertEqual(env["coverage"]["eligible"], 2)

    def test_quoted_session_id_cannot_inject(self):
        self.use_db("full")
        for sid in ("sess_a' or '1'='1", 'sess_a"; drop table model_usage --'):
            with self.subTest(sid=sid):
                with self.assertRaises(zusage.PerfFailure) as caught:
                    self.query("requests", {"scope": {"kind": "session", "session_id": sid}})
                self.assertEqual(caught.exception.code, "INVALID_REQUEST")
        self.assertTrue(self.query("requests", {"scope": {"kind": "all"}})["ok"],
                        "库完好：注入串没有产生任何副作用")


class PerfHostDegradationTests(EnvCase):
    """T14：WorkBuddy、未知宿主、远端身份、单文件远端。"""

    def _make_wb(self):
        wb_db = self.dir / "wb" / "wb.db"
        wb_db.parent.mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(str(wb_db))
        con.execute("create table session_usage (session_id text, used integer, size integer, updated_at integer)")
        con.execute("insert into session_usage values ('s1', 1, 2, 3)")
        con.commit()
        con.close()
        os.environ["ZUSAGE_WORKBUDDY_DB"] = str(wb_db)
        return wb_db

    def test_workbuddy_new_ops_unsupported(self):
        self._make_wb()
        for op in ("requests", "history", "trace", "models"):
            with self.subTest(op=op):
                with self.assertRaises(zusage.PerfFailure) as caught:
                    self.query(op, {}, host="workbuddy")
                exc = caught.exception
                self.assertEqual(exc.code, "UNSUPPORTED")
                self.assertIn("approximate", exc.message.lower())

    def test_remote_identity_rejected_by_whitelist_shape(self):
        self.use_db("full")
        with self.assertRaises(zusage.PerfFailure) as caught:
            self.query("requests", {"scope": {"kind": "session", "session_id": "remote:ssh:old:1"}})
        self.assertEqual(caught.exception.code, "INVALID_REQUEST",
                         "Python 侧对带远端身份的 id 回 INVALID_REQUEST（白名单形状不过）")

    def test_unknown_host_fails_closed_in_cli(self):
        db = fx.build(self.dir / "full", "full")
        out = self.run_cli(db, "perf", "requests", "{}", "--host", "bogus")
        self.assertEqual(out.returncode, 2)
        self.assertEqual(json.loads(out.stdout)["error"]["code"], "UNSUPPORTED_HOST")

    def test_error_reason_key_only_on_new_ops(self):
        db = fx.build(self.dir / "full", "full")
        out = self.run_cli(db, "perf", "requests", json.dumps({"bogus": 1}))
        envelope = json.loads(out.stdout)
        self.assertEqual(out.returncode, 2)
        self.assertIn("reason", envelope["error"], "新操作的 INVALID_REQUEST 带 reason 键")
        self.assertIsNone(envelope["error"]["reason"])
        out = self.run_cli(db, "perf", "requests", json.dumps({"cursor": "!!!"}))
        self.assertEqual(json.loads(out.stdout)["error"]["reason"], "cursor_invalid")
        out = self.run_cli(db, "perf", "caps", json.dumps({"bogus": 1}))
        envelope = json.loads(out.stdout)
        self.assertEqual(out.returncode, 2)
        self.assertNotIn("reason", envelope["error"], "caps 的错误形状一个字节不变")
        out = self.run_cli(db, "perf", "snapshot", json.dumps({"bogus": 1}))
        self.assertNotIn("reason", json.loads(out.stdout)["error"])

    def test_single_file_remote_outputs_are_byte_identical(self):
        """把 zusage.py 单独拷到没有 usage_stats.py 的临时目录：caps 与四个新操作的输出与
        伴随模块在场时逐字节相同（内联兜底 _row_gen_ms；time 钉死让 as_of 可比）。
        对账会话不含首块落章反例（sess_cover/sess_reason 依赖 covers 规则，远端无伴随模块
        时按无证据降级，属预期差异）。"""
        db = fx.build(self.dir / "solo", "full")
        solo_dir = self.dir / "solo-pkg"
        solo_dir.mkdir()
        (solo_dir / "zusage.py").write_bytes((REPO / "zusage.py").read_bytes())
        driver = solo_dir / "driver.py"
        driver.write_text(
            "import sys, time\n"
            "zpath, mode = sys.argv[1], sys.argv[2]\n"
            "if mode == 'with':\n"
            "    sys.path.insert(0, __import__('os').path.dirname(__import__('os').path.abspath(zpath)))\n"
            "time.time = lambda: 1766000000.0\n"
            "sys.argv = [zpath] + sys.argv[3:]\n"
            "exec(compile(open(zpath, 'rb').read(), zpath, 'exec'),"
            " {'__name__': '__main__', '__file__': zpath})\n")
        env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP") if k in os.environ}
        env.update(ZCODE_SESSION_DB_PATH=str(db), HOME=str(self.home), USERPROFILE=str(self.home),
                   PYTHONUTF8="1")
        cases = [
            ["perf", "caps"],
            ["perf", "requests", json.dumps({"scope": {"kind": "session", "session_id": fx.SID["a"]}})],
            ["perf", "history", json.dumps({"scope": {"kind": "session", "session_id": fx.SID["ttft"]}})],
            ["perf", "models", json.dumps({"scope": {"kind": "session", "session_id": fx.SID["ttft"]}})],
            ["perf", "trace", json.dumps({"scope": {"kind": "session", "session_id": fx.SID["a"]}})],
        ]
        for args in cases:
            with self.subTest(args=args[1]):
                with_run = subprocess.run([sys.executable, "-B", str(driver), str(REPO / "zusage.py"),
                                           "with", *args], capture_output=True, encoding="utf-8",
                                          env=env, timeout=120, cwd=str(solo_dir))
                solo_run = subprocess.run([sys.executable, "-B", str(driver), str(solo_dir / "zusage.py"),
                                           "solo", *args], capture_output=True, encoding="utf-8",
                                          env=env, timeout=120, cwd=str(solo_dir))
                self.assertEqual(with_run.returncode, 0, with_run.stderr[-400:])
                self.assertEqual(solo_run.returncode, 0, solo_run.stderr[-400:])
                self.assertEqual(solo_run.stdout, with_run.stdout, "逐字节相同")


class PerfTurnV44Tests(EnvCase):
    """V4.4 轮级统计（_perf_turn_block 扩展）、轮池直取与时间桶（_perf_session_buckets）。
    手算对账走 full 夹具的已知行；桶只断言形状/归属对齐/钳制（不依赖真实时钟的日期）。"""

    def _snap(self, db, body_extra=None):
        body = {"session_id": fx.SID["a"]}
        body.update(body_extra or {})
        out = self.run_cli(db, "perf", "snapshot", json.dumps(body))
        self.assertEqual(out.returncode, 0, out.stderr[-300:])
        return json.loads(out.stdout)

    def test_turn_block_v44_fields_hand_computed(self):
        """turn_weighted 轮：w1=1000token/10000ms→100t/s，w2=1000/2000→500t/s，w3=300/10000
        →30t/s（2026-12-18 起无首字回退 started 窗；加权 2300/22s=104.5）；coverage.eligible
        仍是扫线口径（=3，与 req_eligible 在无工具轮相等但语义不同）。"""
        db = self.use_db("full")
        turns = {t["turn_id"]: t for t in self._snap(db)["data"]["turns"]}
        self.assertIn("turn_weighted", turns)
        tw = turns["turn_weighted"]
        self.assertEqual(tw["req_eligible"], 3)
        self.assertEqual(tw["speed_output_tokens"], 2300)
        self.assertEqual(tw["speed_gen_ms"], 22000)
        self.assertEqual(tw["weighted_tps"], 104.5)
        self.assertEqual(tw["min_tps"], 30.0)
        self.assertEqual(tw["max_tps"], 500.0)
        self.assertEqual(tw["ttft_p50"], 1000)
        self.assertEqual(tw["total_output_tokens"], 2300)
        models = {(m["provider_id"], m["model_id"]): m["n"] for m in tw["models"]}
        self.assertEqual(models, {(fx.PROVIDER, fx.FAST): 3})
        self.assertEqual(tw["coverage"]["eligible"], 3)
        self.assertEqual([p["id"] for p in tw["preview"]], ["w1", "w2", "w3"])
        self.assertFalse(tw["preview_truncated"])
        self.assertEqual(tw["preview"][2]["tps"], 30.0)   # w3 回退 started 窗后可评
        self.assertEqual(turns["turn_weighted"]["preview"][2]["gen_ms"], 10000)

    def test_turn_pool_is_recent_completed_turns_capped_at_twenty(self):
        """轮池=最近完成轮直取：长度 ≤20、completed_at 旧 → 新、每轮带 V4.4 字段；
        直插 22 个完成轮验证 20 轮窗口取的是最近的（最早的 2 轮不进池）。"""
        db = self.use_db("full")
        con = sqlite3.connect(str(db))
        base = fx.T0 + 40 * 24 * 3600 * 1000   # 夹具轮之后（最新）：20 轮窗口全给 t44，夹具轮不挤占
        for i in range(22):
            st = base + i * 3600 * 1000
            con.execute("insert into turn_usage (session_id, turn_id, status, started_at,"
                        " completed_at, model_request_count) values (?,?,?,?,?,?)",
                        (fx.SID["a"], "t44-%02d" % i, "completed", st, st + 60000, 1))
            con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                        " query_source, provider_id, model_id, status, started_at,"
                        " completed_at, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?)",
                        ("r44-%02d" % i, "lr-r44-%02d" % i, fx.SID["a"], "t44-%02d" % i,
                         "main_turn", fx.PROVIDER, fx.FAST, "completed", st, st + 50000, 1000))
        con.commit()
        con.close()
        data = self._snap(db)["data"]
        tids = [t["turn_id"] for t in data["turns"]]
        t44 = [t for t in tids if t.startswith("t44-")]
        self.assertEqual(len(t44), 20, "22 个完成轮只进最近的 20 个")
        self.assertEqual(t44[0], "t44-02")
        self.assertEqual(t44[-1], "t44-21")
        for t in data["turns"]:
            self.assertIn("weighted_tps", t)
            self.assertIn("preview", t)
        cts = [t["completed_at"] for t in data["turns"]]
        self.assertEqual(cts, sorted(cts), "轮池旧 → 新")

    def test_turn_pool_includes_confirmed_subagent_requests(self):
        """子代理归属（2026-12-14 用户定）：权威链（part.childSessionId→callID→
        tool_usage.turn_id）确认的子会话请求进最近轮——轮均速度/有效输出/逐次预览含子
        （preview 行带 sub 标记、主前子后），扫线构成保持主线程（六桶之和=墙钟）；
        复用冲突（子会话工具回执跨两轮）不归属任何轮。"""
        db = self.use_db("full")
        con = sqlite3.connect(str(db))
        now = int(time.time() * 1000)
        st = now - 3600 * 1000
        # 父轮 t_sub：主线程 1 请求（1000tok/8s=125t/s）；确认子会话 c1（900tok/6s=150t/s）
        con.execute("insert into turn_usage (session_id, turn_id, status, started_at,"
                    " completed_at, model_request_count) values (?, 't_sub',"
                    " 'completed', ?, ?, 1)", (fx.SID["a"], st, st + 60000))
        con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                    " query_source, provider_id, model_id, status, started_at, first_token_at,"
                    " completed_at, output_tokens) values ('rm1', 'lrm1', ?, 't_sub',"
                    " 'main_turn', ?, ?, 'completed', ?, ?, ?, 1000)",
                    (fx.SID["a"], fx.PROVIDER, fx.FAST, st, st + 2000, st + 10000))
        con.execute("insert into session (id, project_id, slug, directory, title, version,"
                    " time_created, time_updated, parent_id) values"
                    " ('sess_c1','p1','c1','/w','c1','4.2.0',?,?,?)", (st, st, fx.SID["a"]))
        con.execute("insert into session (id, project_id, slug, directory, title, version,"
                    " time_created, time_updated, parent_id) values"
                    " ('sess_c2','p1','c2','/w','c2','4.2.0',?,?,?)", (st, st, fx.SID["a"]))
        for rid, sid in (("sub-r1", "sess_c1"), ("sub-r2", "sess_c2")):
            con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                        " query_source, provider_id, model_id, status, started_at,"
                        " first_token_at, completed_at, output_tokens) values"
                        " (?,?,?,?, 'subagent', ?, ?, 'completed', ?, ?, ?, 900)",
                        (rid, "lr" + rid, sid, "turn-" + rid, fx.PROVIDER, fx.FAST,
                         st + 5000, st + 7000, st + 13000))
        part_data = json.dumps({"type": "tool", "tool": "Agent", "callID": "call-1",
                                "metadata": {"childSessionId": "sess_c1"},
                                "state": {"input": {"description": "d", "prompt": "p"},
                                          "output": ""}}, separators=(",", ":"))
        conflict_data = json.dumps({"type": "tool", "tool": "Agent", "callID": "call-2",
                                    "metadata": {"childSessionId": "sess_c2"},
                                    "state": {"input": {"description": "d", "prompt": "p"},
                                              "output": ""}}, separators=(",", ":"))
        con.execute("insert into part (id, message_id, session_id, time_created,"
                    " time_updated, data, sequence) values ('p1','m1',?,?,?,?,1)",
                    (fx.SID["a"], st, st, part_data))
        con.execute("insert into part (id, message_id, session_id, time_created,"
                    " time_updated, data, sequence) values ('p2','m2',?,?,?,?,2)",
                    (fx.SID["a"], st, st, conflict_data))
        con.execute("insert into part (id, message_id, session_id, time_created,"
                    " time_updated, data, sequence) values ('p3','m3',?,?,?,?,3)",
                    (fx.SID["a"], st, st, conflict_data))
        con.execute("insert into tool_usage (id, session_id, tool_call_id, tool_name,"
                    " status, started_at, completed_at, turn_id) values"
                    " ('tl1', ?, 'call-1', 'Agent', 'completed', ?, ?, 't_sub')",
                    (fx.SID["a"], st + 4000, st + 14000))
        # 复用冲突：sess_c2 的两个 part.callID 落在不同轮（t_sub 与夹具的更早一轮）
        con.execute("insert into tool_usage (id, session_id, tool_call_id, tool_name,"
                    " status, started_at, completed_at, turn_id) values"
                    " ('tl2', ?, 'call-2', 'Agent', 'completed', ?, ?, 't_sub')",
                    (fx.SID["a"], st + 4000, st + 14000))
        con.execute("insert into tool_usage (id, session_id, tool_call_id, tool_name,"
                    " status, started_at, completed_at, turn_id) values"
                    " ('tl3', ?, 'call-3', 'Agent', 'completed', ?, ?, 'tw')",
                    (fx.SID["a"], st - 90000, st - 80000))
        # 跨轮复用需要第二个 callID→同一子会话：p3 用 call-3 也指 sess_c2（metadata 改写）
        con.execute("update part set data = ? where id = 'p3'",
                    (conflict_data.replace("call-2", "call-3"),))
        # 'tw' 轮行要存在，链路才算「指向另一个父轮」
        con.execute("insert into turn_usage (session_id, turn_id, status, started_at,"
                    " completed_at, model_request_count) values (?, 'tw',"
                    " 'completed', ?, ?, 1)", (fx.SID["a"], st - 120000, st - 60000))
        con.commit()
        con.close()
        snap = self._snap(db)["data"]
        turns = {t["turn_id"]: t for t in snap["turns"]}
        self.assertIn("t_sub", turns)
        blk = turns["t_sub"]
        self.assertEqual(blk["sub_requests"], 1, "确认子 c1 入轮；复用冲突 c2 不归属")
        self.assertEqual((blk["requests"], blk["sub_requests"]), (1, 1))
        self.assertEqual(blk["weighted_tps"], 135.7, "轮均=1900tok/14s（主 125×8s＋子 150×6s，首字窗口口径 token 加权）")
        self.assertEqual([p.get("sub") for p in blk["preview"]], [None, True], "逐次预览主前子后、子带标记")
        self.assertEqual(blk["req_eligible"], 2, "有效速度样本含子")
        self.assertIsNotNone(blk["composition"], "扫线构成保持主线程（不为空）")
        self.assertEqual(blk["sub_truncated"], False)
        # 复用冲突子 c2 的请求也不进任何轮（t_sub 的 sub 只有 c1 的 1 条）
        env = self.query("requests", {"scope": {"kind": "turn", "session_id": fx.SID["a"],
                                                "turn_id": "t_sub"}, "limit": 50})
        items = env["data"]["items"]
        self.assertEqual(len(items), 2, "逐次列表=主 1+确认子 1（冲突子不并）")
        sub_items = [it for it in items if it.get("is_child")]
        self.assertEqual(len(sub_items), 1)
        self.assertEqual(sub_items[0]["session_id"], "sess_c1")
        self.assertEqual(sub_items[0]["source"], "sub")
        # BLOCKER 回归锁：filter/window 必须同样约束子代理分支（sub_scope 走 _perf_op_filter，
        # 不得让「OR 子分支」绕过 sources 过滤或翻页时间窗）
        env_main = self.query("requests", {"scope": {"kind": "turn", "session_id": fx.SID["a"],
                                                      "turn_id": "t_sub"}, "limit": 50,
                                           "filter": {"sources": ["main"]}})
        self.assertEqual([it for it in env_main["data"]["items"] if it.get("is_child")], [],
                         "sources=[main] 时子代理行必须被滤掉")
        self.assertEqual(len(env_main["data"]["items"]), 1, "只留主线程行")
        env_win = self.query("requests", {"scope": {"kind": "turn", "session_id": fx.SID["a"],
                                                    "turn_id": "t_sub"}, "limit": 50,
                                          "window": {"since_ms": st - 1000, "until_ms": st + 4000}})
        self.assertEqual([it for it in env_win["data"]["items"] if it.get("is_child")], [],
                         "时间窗外（按 started_at）的子行必须被滤掉")
        self.assertEqual(len(env_win["data"]["items"]), 1, "窗口只罩住主线程行")

    def test_turn_pool_subagent_attribution_windows_branch(self):
        """窗口函数缺席（模拟 SQLite <3.25）时的回退分支：按轮合计预算，归属结论与
        主分支一致（同一夹具同一轮 sub_requests=1）。进程内跑，monkeypatch 窗口探测。"""
        db = self.use_db("full")
        con = sqlite3.connect(str(db))
        now = int(time.time() * 1000)
        st = now - 3600 * 1000
        con.execute("insert into turn_usage (session_id, turn_id, status, started_at,"
                    " completed_at, model_request_count) values (?, 't_fb', 'completed', ?, ?, 1)",
                    (fx.SID["a"], st, st + 60000))
        con.execute("insert into session (id, project_id, slug, directory, title, version,"
                    " time_created, time_updated, parent_id) values"
                    " ('sess_fb','p1','fb','/w','fb','4.2.0',?,?,?)", (st, st, fx.SID["a"]))
        con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                    " query_source, provider_id, model_id, status, started_at, first_token_at,"
                    " completed_at, output_tokens) values"
                    " ('fb-r1', 'fb-lr1', 'sess_fb', 'fb-t', 'subagent', ?, ?, 'completed', ?, ?, ?, 900)",
                    (fx.PROVIDER, fx.FAST, st + 5000, st + 7000, st + 13000))
        con.execute("insert into part (id, message_id, session_id, time_created,"
                    " time_updated, data, sequence) values ('fbp1','fbm1',?,?,?,?,1)",
                    (fx.SID["a"], st, st,
                     json.dumps({"type": "tool", "tool": "Agent", "callID": "fb-call",
                                 "metadata": {"childSessionId": "sess_fb"},
                                 "state": {"input": {"description": "d", "prompt": "p"},
                                           "output": ""}}, separators=(",", ":"))))
        con.execute("insert into tool_usage (id, session_id, tool_call_id, tool_name,"
                    " status, started_at, completed_at, turn_id) values"
                    " ('fbtl', ?, 'fb-call', 'Agent', 'completed', ?, ?, 't_fb')",
                    (fx.SID["a"], st + 4000, st + 14000))
        con.commit()
        con.close()
        saved = zusage._perf_sqlite_window_ok
        zusage._perf_sqlite_window_ok = lambda: False   # 模拟旧宿主：回退分支
        self.addCleanup(setattr, zusage, "_perf_sqlite_window_ok", saved)
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["a"])
        turns = {t["turn_id"]: t for t in snap["data"]["turns"]}
        self.assertEqual(turns["t_fb"]["sub_requests"], 1, "回退分支同链同结论：确认子入轮")

    def test_snapshot_envelope_within_budget_at_full_pool(self):
        """32KiB 信封预算（审查 MAJOR）：20 轮 ×6 请求的满池会话，快照整份 ≤32KiB；
        只有最新 _PERF_TURN_PREVIEW_KEEP(5) 轮带逐次预览，更旧的轮预览置空且如实标 truncated。"""
        db = self.use_db("full")
        con = sqlite3.connect(str(db))
        base = fx.T0 + 60 * 86400000
        for i in range(20):
            st = base + i * 300000
            con.execute("insert into turn_usage (session_id, turn_id, status, started_at,"
                        " completed_at, model_request_count) values (?, ?, 'completed', ?, ?, 6)",
                        (fx.SID["a"], "sz%02d" % i, st, st + 240000))
            for k in range(6):
                con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                            " query_source, provider_id, model_id, status, started_at,"
                            " first_token_at, completed_at, output_tokens) values"
                            " (?, ?, ?, ?, 'main_turn', ?, ?, 'completed', ?, ?, ?, 500)",
                            ("szr-%02d-%d" % (i, k), "szlr-%02d-%d" % (i, k), fx.SID["a"],
                             "sz%02d" % i, fx.PROVIDER, fx.FAST,
                             st + k * 30000, st + k * 30000 + 500, st + k * 30000 + 5000))
        con.commit()
        con.close()
        out = self.run_cli(db, "perf", "snapshot", json.dumps({"session_id": fx.SID["a"]}))
        self.assertEqual(out.returncode, 0, out.stderr[-300:])
        env = json.loads(out.stdout)
        turns = env["data"]["turns"]
        self.assertEqual(len(turns), 20, "满池 20 轮")
        with_prev = [t for t in turns if t["preview"]]
        self.assertEqual(len(with_prev), 5, "只有最新 5 轮带逐次预览（32KiB 预算）")
        self.assertTrue(all(t["preview_truncated"] for t in turns if not t["preview"]),
                        "被瘦身轮如实标 preview_truncated（按需读全量）")
        self.assertLessEqual(len(out.stdout.encode("utf-8")), 32768,
                             "快照整份 ≤32KiB（实测 %d 字节）" % len(out.stdout.encode("utf-8")))

    def test_history_running_rows_are_not_damage(self):
        """started_at 轴下在途行（running、无完成端点）合法在窗：不置 partial、不计入
        total/excluded；终态行缺端点仍照旧记损伤。覆盖范围含在途行（started 轴）。"""
        db = self.use_db("full")
        con = sqlite3.connect(str(db))
        now = int(time.time() * 1000)
        st = now - 3600000   # 今天内（独立会话：总数断言不受夹具污染）
        con.execute("insert into session (id, project_id, slug, directory, title, version,"
                    " time_created, time_updated) values"
                    " ('sess_run','p1','run','/w','run','4.2.0',?,?)", (st, st))
        con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                    " query_source, provider_id, model_id, status, started_at,"
                    " completed_at, output_tokens) values"
                    " ('run1', 'lrun1', 'sess_run', 't_run', 'main_turn', ?, ?, 'running', ?, NULL, 0)",
                    (fx.PROVIDER, fx.FAST, st))
        con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                    " query_source, provider_id, model_id, status, started_at,"
                    " first_token_at, completed_at, output_tokens) values"
                    " ('done1', 'ldone1', 'sess_run', 't_run', 'main_turn', ?, ?, 'completed', ?, ?, ?, 500)",
                    (fx.PROVIDER, fx.FAST, st + 1000, st + 1200, st + 5000))
        con.commit()
        con.close()
        env = self.query("history", {"scope": {"kind": "session", "session_id": "sess_run"}})
        cov = env["coverage"]
        self.assertFalse(cov["partial"], "在途行不算数据损伤")
        self.assertEqual(cov["total"], 1, "在途行不计入已完成样本")
        self.assertNotIn("missing_endpoint", cov["excluded_by_reason"], "在途行不记损伤排除")
        self.assertEqual(env["data"]["buckets"][-1]["requests"], 1, "桶只数完成行")

    def test_env_scan_max_guard(self):
        """ZUSAGE_PERF_HIST_SCAN_MAX 解析防呆：失败/非正整数回落默认；只许缩小不许放大。"""
        cases = [(None, 120000), ("abc", 120000), ("-1", 120000), ("0", 120000),
                 ("5000", 5000), ("999999", 120000)]
        name = "ZUSAGE_PERF_HIST_SCAN_MAX"
        saved = os.environ.get(name)
        try:
            for raw, want in cases:
                if raw is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = raw
                self.assertEqual(zusage._perf_env_scan_max(), want, "env=%r" % raw)
        finally:
            if saved is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = saved

    def test_turn_block_subs_pure_accounting(self):
        """_perf_turn_block 纯函数：subs 只进速度/输出/模型/预览；越墙子如实记排除；
        构成与墙钟不受子请求影响。"""
        turn = {"turn_id": "t", "started_at": 0, "completed_at": 10000, "status": "completed",
                "model_request_count": 1}
        main = {"id": "m1", "query_source": "main_turn", "provider_id": "p", "model_id": "M",
                "status": "completed", "started_at": 0, "first_token_at": 1000,
                "completed_at": 5000, "output_tokens": 500, "reasoning_tokens": 0}
        covers = {}
        blk0 = zusage._perf_turn_block(turn, [dict(main)], [], covers)
        self.assertEqual(blk0["weighted_tps"], 125.0, "主=500tok/4s（首字窗口口径）")
        sub_in = {"id": "s1", "query_source": "subagent", "provider_id": "p", "model_id": "S",
                  "status": "completed", "started_at": 1000, "first_token_at": 2000,
                  "completed_at": 7000, "output_tokens": 1500, "reasoning_tokens": 0}   # 1500/5s=300t/s
        sub_out = {"id": "s2", "query_source": "subagent", "provider_id": "p", "model_id": "S",
                   "status": "completed", "started_at": 20000, "first_token_at": 20100,
                   "completed_at": 25000, "output_tokens": 999, "reasoning_tokens": 0}   # 越墙 → excluded
        blk = zusage._perf_turn_block(turn, [dict(main)], [], covers, subs=[sub_in, sub_out])
        self.assertEqual(blk["weighted_tps"], 222.2, "轮均=2000tok/9s（含子，首字窗口口径）")
        self.assertEqual(blk["sub_requests"], 1, "越墙子不入统计")
        self.assertEqual(blk["sub_excluded_by_reason"].get("outside_wall"), 1, "越墙子记子账本（审查 MAJOR-N2：不动主扫线与 partial）")
        self.assertFalse(blk["coverage"]["partial"], "越墙子不把构成误标不完整")
        self.assertEqual(blk["composition"], blk0["composition"], "构成不受子请求影响")
        self.assertEqual([p.get("sub") for p in blk["preview"]], [None, True], "主前子后")

    def test_turn_preview_keeps_extremes_and_model_switch(self):
        """_perf_turn_preview 纯函数：少量锚点（首/尾/最低/最高/模型切换）全保留且如实
        标记截断；锚点超上限时截后段（最新状态优先）。"""
        rows = []
        for i in range(20):
            rows.append({"id": "r%d" % i, "at": 1000 + i, "status": "completed",
                         "provider_id": "p", "model_id": "A",
                         "tps": 100.0 + i, "ttft_ms": None, "gen_ms": 1000, "output_tokens": 100})
        rows[3]["tps"] = 1.0     # 最低（前段）
        rows[17]["tps"] = 999.0  # 最高（后段）
        rows[7]["model_id"] = "B"   # 模型切换点
        preview, truncated = zusage._perf_turn_preview(rows)
        ids = [p["id"] for p in preview]
        self.assertTrue(truncated, "20 行 > 预览预算：如实标记（不冒充全量）")
        self.assertLessEqual(len(preview), 6)
        for i in (0, 3, 7, 17, 19):   # 锚点总数 5 ≤ 预算：首/最低/切换/最高/尾全保留
            self.assertIn("r%d" % i, ids)
        dense = [{"id": "d%d" % i, "at": i, "status": "completed", "provider_id": "p",
                  "model_id": "m%d" % i, "tps": 100.0, "ttft_ms": None, "gen_ms": 1000,
                  "output_tokens": 10} for i in range(20)]   # 每行都换模型：锚点=全部行
        preview, truncated = zusage._perf_turn_preview(dense)
        self.assertTrue(truncated)
        self.assertEqual(len(preview), 6)
        self.assertEqual([p["id"] for p in preview], ["d14", "d15", "d16", "d17", "d18", "d19"],
                         "锚点超上限：截后段（最新状态优先）")

    def test_turn_preview_short_rows_all_kept(self):
        rows = [{"id": "r%d" % i, "at": i, "status": "completed", "provider_id": "p",
                 "model_id": "m", "tps": 100.0 + i, "ttft_ms": None, "gen_ms": 1000,
                 "output_tokens": 10} for i in range(4)]
        preview, truncated = zusage._perf_turn_preview(rows)
        self.assertFalse(truncated)
        self.assertEqual(len(preview), 4)

    def test_turn_preview_budget_boundary_all_kept(self):
        rows = [{"id": "r%d" % i, "at": i, "status": "completed", "provider_id": "p",
                 "model_id": "m%d" % (i % 2), "tps": 100.0 + i, "ttft_ms": None, "gen_ms": 1000,
                 "output_tokens": 10} for i in range(6)]
        preview, truncated = zusage._perf_turn_preview(rows)
        self.assertFalse(truncated)
        self.assertEqual(len(preview), 6)
        self.assertEqual([r["id"] for r in preview], ["r0", "r1", "r2", "r3", "r4", "r5"])

    def test_snapshot_buckets_align_and_clamp(self):
        """桶形状：日桶界按 tz 偏移折算本地日界（(from+off) 对齐日界），小时桶对齐整点，
        ongoing 标记与 until 的一致性；tz_offset_min 非法值（越界/非整数）钳成 0，
        输出与缺省同构。"""
        db = self.use_db("full")
        data = self._snap(db, {"tz_offset_min": 480})["data"]
        self.assertIn("buckets", data)
        b = data["buckets"]
        self.assertIsInstance(b["days"], list)
        self.assertIsInstance(b["hours"], list)
        for d in b["days"]:
            self.assertEqual(d["until_ms"] - d["from_ms"], 86400000)
            self.assertEqual((d["from_ms"] + 480 * 60000) % 86400000, 0, "日界本地对齐")
            self.assertIsInstance(d["ongoing"], bool)
            if d["gen_ms"] > 0:
                self.assertIsNotNone(d["weighted_tps"])
        for h in b["hours"]:
            self.assertEqual(h["until_ms"] - h["from_ms"], 3600000)
            self.assertEqual((h["from_ms"] + 480 * 60000) % 3600000, 0, "小时界本地对齐")
        base = self._snap(db)["data"]["buckets"]
        clamp_hi = self._snap(db, {"tz_offset_min": 9999})["data"]["buckets"]
        clamp_bad = self._snap(db, {"tz_offset_min": "480"})["data"]["buckets"]
        self.assertEqual(base["days"], clamp_hi["days"], "越界偏移按 0 钳制")
        self.assertEqual(base["days"], clamp_bad["days"], "非整数偏移按 0 钳制")

    def test_session_buckets_recent_rows_alignment(self):
        """插近期行直调 _perf_session_buckets：日/小时界本地对齐（tz=480）、观测与有效
        分开计数、日桶加权手算、ongoing 只在未结束桶。"""
        db = self.use_db("full")
        con = sqlite3.connect(str(db))
        now = int(time.time() * 1000)
        # 去时爆：锚定本地今天 02:00 当「现在」——now-1h 的行零点后一小时会掉进昨天
        now = (now + 480 * 60000) // 86400000 * 86400000 - 480 * 60000 + 2 * 3600 * 1000
        for i, ct in enumerate((now - 3600 * 1000, now - 60 * 1000, now - 25 * 3600 * 1000)):
            st = ct - 20000
            con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                        " query_source, provider_id, model_id, status, started_at,"
                        " first_token_at, completed_at, output_tokens)"
                        " values (?,?,?,?,?,?,?,?,?,?,?,?)",
                        ("b44-%d" % i, "lr-b44-%d" % i, fx.SID["a"], "tb44-%d" % i, "main_turn",
                         fx.PROVIDER, fx.FAST, "completed", st, st + 1000, ct, 1000 if i < 2 else 500))
        con.commit()
        con.close()
        session = zusage._perf_open(self.ctx())
        mu_cols = zusage._perf_columns(session._con, "model_usage")
        out = zusage._perf_session_buckets(session, fx.SID["a"], False, mu_cols, frozenset(), now, 480)
        self.assertGreaterEqual(len(out["days"]), 2)
        self.assertLessEqual(len(out["days"]), 30)
        for d in out["days"]:
            self.assertEqual(d["until_ms"] - d["from_ms"], 86400000)
            self.assertEqual((d["from_ms"] + 480 * 60000) % 86400000, 0, "日界本地对齐")
        self.assertEqual(sum(d["requests"] for d in out["days"]), 3)
        self.assertEqual(sum(h["requests"] for h in out["hours"]), 2, "小时桶只收今天的行")
        for h in out["hours"]:
            self.assertEqual(h["until_ms"] - h["from_ms"], 3600000)
            self.assertEqual((h["from_ms"] + 480 * 60000) % 3600000, 0, "小时界本地对齐")
        tz = 480 * 60000
        today0 = (now + tz) // 86400000 * 86400000 - tz
        today = [d for d in out["days"] if d["from_ms"] == today0][0]
        self.assertEqual(today["eligible"], 2)
        self.assertEqual(today["weighted_tps"], 52.6)   # 2000token / 38s（各 19000ms 窗）
        self.assertTrue(today["ongoing"])
        self.assertEqual(today["gen_ms"], 38000)        # first_token 窗：20000-1000

    def test_turn_models_capped_and_envelope_bounded(self):
        """病态多模型轮：models 按计数降序留前 8＋other 汇总（32KiB 信封预算的边界钉）。"""
        db = self.use_db("full")
        con = sqlite3.connect(str(db))
        st = fx.T0 + 90 * 24 * 3600 * 1000
        con.execute("insert into turn_usage (session_id, turn_id, status, started_at,"
                    " completed_at, model_request_count) values (?,?,?,?,?,?)",
                    (fx.SID["a"], "t44many", "completed", st, st + 60000, 40))
        for i in range(40):
            con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                        " query_source, provider_id, model_id, status, started_at, first_token_at,"
                        " completed_at, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?)",
                        ("m44-%02d" % i, "lr-m44-%02d" % i, fx.SID["a"], "t44many", "main_turn",
                         fx.PROVIDER, "Model-%02d" % i, "completed", st + i * 1000,
                         st + i * 1000 + 500, st + i * 1000 + 900, 100))
        con.commit()
        con.close()
        body = self._snap(db)
        turn = [x for x in body["data"]["turns"] if x["turn_id"] == "t44many"][0]
        self.assertEqual(len([m for m in turn["models"] if m["model_id"] != "other"]), 8)
        other = [m for m in turn["models"] if m["model_id"] == "other"]
        self.assertEqual(len(other), 1)
        self.assertEqual(other[0]["n"], 32)
        self.assertLess(len(json.dumps(body).encode()), 32768, "整份信封 ≤32KiB（含病态轮）")

    def test_bucket_add_out_pure_hand_computed(self):
        """桶累加/输出纯函数手算：观测计数与有效样本分开；models 一律出（单模型也出）、
        多模型出 top 计数＋other；细分序列只出有速度样本的槽；ongoing 按 until>as_of。"""
        b = zusage._perf_bucket_new(1000, 3600000)
        good = {"eligible": True, "output_tokens": 1000, "gen_ms": 4000,
                "provider_id": "p", "model_id": "m1"}
        zusage._perf_bucket_add(b, good)
        zusage._perf_bucket_add(b, dict(good, model_id="m2", output_tokens=500, gen_ms=1000))
        zusage._perf_bucket_add(b, dict(good, eligible=False, output_tokens=70))
        out = zusage._perf_bucket_out(b, 1000 + 3600000 - 1)
        self.assertEqual(out["requests"], 3)
        self.assertEqual(out["eligible"], 2)
        self.assertEqual(out["output_tokens"], 1500)
        self.assertEqual(out["gen_ms"], 5000)
        self.assertEqual(out["weighted_tps"], 300.0)   # 1500/5s
        self.assertTrue(out["ongoing"])
        self.assertIn("models", out, "桶输出带模型行")
        self.assertNotIn("samples", out, "没给本地时刻就没有细分序列")
        mm = {(m["model_id"]): m["n"] for m in out["models"]}
        self.assertEqual(mm, {"m1": 2, "m2": 1})
        done = zusage._perf_bucket_out(b, 1000 + 3600000 + 5)
        self.assertFalse(done["ongoing"])
        single = zusage._perf_bucket_new(0, 3600000)
        zusage._perf_bucket_add(single, good)
        s_out = zusage._perf_bucket_out(single, 1)
        # 2026-12-11：单模型也带 models（HUD 气泡要显示模型行）；没有「其余」就不出 models_other_n
        self.assertEqual(s_out["models"], [{"provider_id": "p", "model_id": "m1", "n": 1}], "单模型也输出模型明细")
        self.assertNotIn("models_other_n", s_out)
        # 一个桶里挤了 5 个模型：按请求数降序留前 4 个，第 5 个的请求数并入 models_other_n
        five = zusage._perf_bucket_new(0, 3600000)
        for k in range(5):
            for _ in range(5 - k):   # m1×5、m2×4、m3×3、m4×2、m5×1
                zusage._perf_bucket_add(five, dict(good, model_id="m%d" % (k + 1)), 60000)
        f_out = zusage._perf_bucket_out(five, 3600000 + 5)
        self.assertEqual([(m["model_id"], m["n"]) for m in f_out["models"]], [("m1", 5), ("m2", 4), ("m3", 3), ("m4", 2)],
                         "模型行按请求数降序、最多 4 个")
        self.assertIn("models_other_n", f_out, "有第 5 个模型就要出 models_other_n")
        self.assertEqual(f_out["models_other_n"], 1, "第 5 个模型的请求数并入 models_other_n")
        self.assertEqual(f_out["requests"], 15, "桶的请求总数不受模型行截断影响")
        # 桶内细分速度序列：给了本地时刻才累计；只出有速度样本的槽，槽起点＝桶起点＋槽号×细分粒度
        self.assertNotIn("samples", s_out, "没给本地时刻就没有细分序列")
        hour = zusage._perf_bucket_new(0, 3600000)   # 小时桶 → 5 分钟槽
        zusage._perf_bucket_add(hour, good, 4 * 60000)                    # 槽 0：1000 tok / 4 s = 250
        zusage._perf_bucket_add(hour, dict(good, output_tokens=500, gen_ms=1000), 13 * 60000)   # 槽 2：500 t/s
        zusage._perf_bucket_add(hour, dict(good, eligible=False), 20 * 60000)   # 无速度资格：不进序列
        self.assertEqual(zusage._perf_bucket_out(hour, 1)["samples"],
                         [{"from_ms": 0, "weighted_tps": 250.0}, {"from_ms": 600000, "weighted_tps": 500.0}])
        day = zusage._perf_bucket_new(0, zusage._PERF_DAY_MS)   # 日桶 → 小时槽
        zusage._perf_bucket_add(day, good, 3 * 3600000)
        self.assertEqual(zusage._perf_bucket_out(day, 1)["samples"], [{"from_ms": 3 * 3600000, "weighted_tps": 250.0}])
        # 槽号按「桶内偏移」算：本地时刻先对桶跨度取余（65 分钟落在这一小时的第二个 5 分钟槽，不是第 13 个槽）
        later = zusage._perf_bucket_new(0, 3600000)
        zusage._perf_bucket_add(later, good, 65 * 60000)
        self.assertEqual(zusage._perf_bucket_out(later, 1)["samples"], [{"from_ms": 300000, "weighted_tps": 250.0}],
                         "槽起点＝桶起点＋槽号×细分粒度，桶的跨度是 3600000")
        # 有速度资格、但生成耗时为 0 的样本：不进序列（否则是除零），也不让整条查询失败
        zero = zusage._perf_bucket_new(0, 3600000)
        zusage._perf_bucket_add(zero, dict(good, output_tokens=1000, gen_ms=0), 4 * 60000)
        self.assertEqual(zusage._perf_samples_out(0, 3600000, zero["subs"]), [], "生成耗时为 0 的槽不出")
        self.assertNotIn("samples", zusage._perf_bucket_out(zero, 1), "整桶照常输出、不抛，没有可出的细分点就不带 samples 键")


class PerfTurnBudgetTests(EnvCase):
    """F02（§6）：轮池每轮独立预算——超大轮次不得挤占其它轮次；截断按宿主真实数量披露。"""

    def _mkdb(self, path, giant=12000, small=3, small_turns=5):
        con = sqlite3.connect(str(path))
        con.executescript(fx.SCHEMA)
        now = int(time.time() * 1000)
        con.execute("insert into session (id, project_id, slug, directory, title, title_source,"
                    " version, time_created, time_updated) values (?,?,?,?,?, 'default', ?, ?, ?)",
                    ("sess_giant", "proj_g", "slug-g", "/tmp/g", "t-g", "4.2.0", now, now))
        payload = []
        turns = []
        base = now - 24 * 3600 * 1000

        def req_rows(tid, n, start):
            for k in range(n):
                st = start + k * 3000
                payload.append(("%s-%05d" % (tid, k), "lr-%s-%05d" % (tid, k), "sess_giant", tid,
                                "main_turn", fx.PROVIDER, fx.FAST, "completed", st, st + 1000,
                                st + 11000, 1000))

        # 巨型轮最旧（12000 行），5 个小轮更新（各 small 行）——旧全局 LIMIT 会被巨型轮吃光
        req_rows("tg", giant, base)
        turns.append(("tg", "completed", base, base + giant * 3000, giant))
        for t in range(small_turns):
            tid = "ts%d" % t
            st = base + (24 * 3600 - 600 + t * 60) * 1000
            req_rows(tid, small, st)
            turns.append((tid, "completed", st, st + small * 3000, small))
        con.executemany("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                        " query_source, provider_id, model_id, status, started_at, first_token_at,"
                        " completed_at, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?)", payload)
        con.executemany("insert into turn_usage (session_id, turn_id, status, started_at,"
                        " completed_at, model_request_count) values (?,?,?,?,?,?)",
                        [("sess_giant",) + t for t in turns])
        con.commit()
        con.close()

    def _turn_map(self, env):
        return {t["turn_id"]: t for t in env["data"]["turns"]}

    def test_giant_turn_cannot_starve_others_window_path(self):
        """窗口函数路径：巨型轮只保留每轮预算 1000（reqs_truncated 如实），
        小轮拿到全部行、速度可算——不再被全局 LIMIT 挤成空。"""
        db = self.dir / "g" / "db.sqlite"
        self.dir.joinpath("g").mkdir(parents=True, exist_ok=True)
        self._mkdb(db)
        out = self.run_cli(db, "perf", "snapshot", json.dumps({"session_id": "sess_giant"}))
        self.assertEqual(out.returncode, 0, out.stderr[-300:])
        env = json.loads(out.stdout)
        tm = self._turn_map(env)
        self.assertEqual(len(tm), 6, "6 个完成轮全部入池")
        g = tm["tg"]
        self.assertTrue(g["reqs_truncated"], "巨型轮 12000>1000：截断如实披露")
        self.assertLessEqual(len(g["preview"]), 6, "预览有界（同速同模型确定性摘要只留首末）")
        self.assertTrue(g["preview_truncated"], "预览截断如实标记（不冒充全量）")
        self.assertEqual(g["requests"], 12000, "requests 用宿主真实数量")
        for t in range(5):
            small = tm["ts%d" % t]
            self.assertFalse(small["reqs_truncated"], "小轮完整读取")
            self.assertIsNotNone(small["weighted_tps"], "小轮速度可算（没有被挤占成空）")
            self.assertEqual(len(small["preview"]), 3, "小轮预览=全部请求")

    def test_truncation_not_claimed_when_host_count_includes_out_of_condition_rows(self):
        """R1-P2 口径：宿主 model_request_count 若含主条件外的行（如子代理），读不满
        预算（<1000 行）时不得报 reqs_truncated——截断披露只认「真把预算读满仍不够」。"""
        db = self.dir / "cnt" / "db.sqlite"
        self.dir.joinpath("cnt").mkdir(parents=True, exist_ok=True)
        self._mkdb(db, giant=0, small=900, small_turns=1)
        # 手工把该轮的宿主计数顶到 1200（>900 行读数，但 900 < 1000 预算）
        import sqlite3 as s3
        con = s3.connect(str(db))
        con.execute("update turn_usage set model_request_count = 1200 where turn_id = 'ts0'")
        con.commit()
        con.close()
        out = self.run_cli(db, "perf", "snapshot", json.dumps({"session_id": "sess_giant"}))
        self.assertEqual(out.returncode, 0, out.stderr[-300:])
        tm = self._turn_map(json.loads(out.stdout))
        self.assertEqual(tm["ts0"]["requests"], 1200, "requests 仍用宿主真实数量")
        self.assertFalse(tm["ts0"]["reqs_truncated"], "读不满预算：不虚报截断（子代理口径差不背锅）")

    def test_giant_turn_cannot_starve_others_fallback_path(self):
        """SQLite <3.25 回退（有界逐轮）：同样的独立预算结论。"""
        db = self.dir / "gf" / "db.sqlite"
        self.dir.joinpath("gf").mkdir(parents=True, exist_ok=True)
        self._mkdb(db, giant=1200, small=3, small_turns=2)
        from unittest import mock
        with mock.patch.object(zusage, "_perf_sqlite_window_ok", lambda: False):
            out = self.run_cli(db, "perf", "snapshot", json.dumps({"session_id": "sess_giant"}))
        self.assertEqual(out.returncode, 0, out.stderr[-300:])
        tm = self._turn_map(json.loads(out.stdout))
        self.assertTrue(tm["tg"]["reqs_truncated"])
        self.assertFalse(tm["ts0"]["reqs_truncated"])
        self.assertIsNotNone(tm["ts0"]["weighted_tps"])
        self.assertTrue(tm["ts1"]["reqs_truncated"] is False)


class PerfRecentTests(EnvCase):
    """F07（§9）：perf recent 轻量投影——默认打开只算最近档要画的东西，
    不碰全库基线／逐请求 as-of／工具类别 P50／旧会话时间桶；legacy snapshot 完整保留。"""

    def test_recent_skips_heavy_projections_and_keeps_shape(self):
        db = self.use_db("full")
        # 计数器只挂「重量级投影」自己的函数；_perf_nearest_rank 是轮块 TTFT 也在用的
        # 共享原语，不是重量级投影的判据，不挂。
        counts = {"_perf_session_buckets": 0, "_perf_baseline_group_plan": 0,
                  "_perf_asof_baseline": 0}
        originals = {}

        def make_wrap(name):
            orig = getattr(zusage, name)

            def wrap(*a, **k):
                counts[name] += 1
                return orig(*a, **k)
            return wrap

        for name in counts:
            originals[name] = getattr(zusage, name)
        try:
            for name in counts:
                setattr(zusage, name, make_wrap(name))
            env = zusage._perf_recent(self.ctx(), fx.SID["a"])
            self.assertEqual(env["op"], "recent")
            self.assertEqual(env["ok"], True)
            self.assertEqual(env["data"]["session_id"], fx.SID["a"])
            self.assertEqual(env["data"]["profile"], "recent")
            self.assertGreater(len(env["data"]["turns"]), 0, "轮池在（HUD 主图数据）")
            self.assertIsNotNone(env["data"]["latest_request"], "最近请求在")
            self.assertIn("coverage", env)
            for name in ("_perf_session_buckets", "_perf_baseline_group_plan",
                         "_perf_asof_baseline"):
                self.assertEqual(counts[name], 0, "recent 不执行重量级投影：%s" % name)
            self.assertNotIn("baseline", env["data"])
            self.assertNotIn("buckets", env["data"])
            self.assertNotIn("tools", env["data"])
            self.assertNotIn("requests", env["data"])
            self.assertNotIn("trend", env["data"])
            # 对照：legacy snapshot 在同一计数器下必须被抓住（计数器有效性的反证）
            zusage._perf_snapshot(self.ctx(), fx.SID["a"])
            self.assertGreaterEqual(counts["_perf_session_buckets"], 1,
                                    "对照：snapshot 会调用时间桶（计数器有效）")
        finally:
            for name, orig in originals.items():
                setattr(zusage, name, orig)

    def test_recent_cli_and_strict_option_gate(self):
        db = self.use_db("full")
        out = self.run_cli(db, "perf", "recent", json.dumps({"session_id": fx.SID["a"],
                                                             "tz_offset_min": 480}))
        self.assertEqual(out.returncode, 0, out.stderr[-300:])
        env = json.loads(out.stdout)
        self.assertEqual((env["op"], env["ok"]), ("recent", True))
        self.assertEqual(env["data"]["profile"], "recent")
        # 回执必须回显所查会话（渲染端身份核验就靠它；CLI 参数提取曾经漏掉 recent 导致恒 null）
        self.assertEqual(env["data"]["session_id"], fx.SID["a"])
        bad = self.run_cli(db, "perf", "recent", json.dumps({"session_id": fx.SID["a"], "bogus": 1}))
        self.assertEqual(bad.returncode, 2, "未知选项键拒绝（与 snapshot 同门）")
        body = json.loads(bad.stdout)
        self.assertEqual(body["error"]["code"], "INVALID_REQUEST")


class PerfModelStatsTests(EnvCase):
    """V4.5 双栏排行的数据增量（specs/raxbox-performance.md §8 V4.5「数据增量」）：轮块与最近档
    范围级 model_stats 只增不改——每模型 requests／eligible／output_tokens／gen_ms 取自与轮均
    速度同一条有效请求流；last_model 是最近完成轮的最后一条主请求。"""

    TZ = 480

    def _recent(self, sid):
        return zusage._perf_recent(self.ctx(), sid, self.TZ)["data"]

    def _by_key(self, entries):
        return {(m["provider_id"], m["model_id"]): m for m in entries}

    def _expected(self, count, extras):
        """按夹具自己的行逐条走 _perf_request_metrics 累出来的期望（不另抄一份常数）。"""
        acc = {}
        for row in fx._models_plan(count, extras)["requests"]:
            m = zusage._perf_request_metrics(row, frozenset())
            key = (row["provider_id"], row["model_id"])
            e = acc.setdefault(key, [0, 0, 0, 0])
            e[0] += 1
            if m["eligible"]:
                e[1] += 1
                e[2] += m["output_tokens"]
                e[3] += m["gen_ms"]
        return acc

    def test_turn_block_model_stats_weighted_not_averaged(self):
        """算术：Model-00 同一轮 100tok/1s 与 900tok/3s → Σ1000tok/Σ4s = 250.0（不是 200）；
        既有 models[].n 原义不变；无速度身份 requests 照计、eligible=0、gen_ms=0。"""
        db = self.use_db("models:10:x")
        turns = {t["turn_id"]: t for t in self._recent(fx.SID["models"])["turns"]}
        stats = self._by_key(turns["turn_models_00"]["model_stats"])
        m0 = stats[(fx.MODELS_PROVIDER, "Model-00")]
        self.assertEqual((m0["requests"], m0["eligible"], m0["output_tokens"], m0["gen_ms"]), (2, 2, 1000, 4000))
        self.assertEqual(m0["output_tokens"] * 1000.0 / m0["gen_ms"], 250.0)
        self.assertNotEqual(m0["output_tokens"] * 1000.0 / m0["gen_ms"], 200.0)
        self.assertEqual([(m["provider_id"], m["model_id"], m["n"]) for m in turns["turn_models_00"]["models"]],
                         [(fx.MODELS_PROVIDER, "Model-00", 2)], "既有 models 原义不变")
        self.assertNotIn("model_stats_folded", turns["turn_models_00"])
        slow_turn = [t for t in turns.values() if any(m["model_id"] == "Model-02" for m in t["model_stats"])][0]
        slow = self._by_key(slow_turn["model_stats"])[(fx.MODELS_PROVIDER, "Model-02")]
        self.assertEqual((slow["requests"], slow["eligible"], slow["output_tokens"], slow["gen_ms"]), (3, 0, 0, 0),
                         "无速度的请求（未完成 not_completed）：计入 requests，不进分子分母")
        for t in turns.values():
            self.assertEqual(sum(m["requests"] for m in t["model_stats"]), sum(m["n"] for m in t["models"]),
                             "requests 与 models[].n 同口径（主＋确认归属的子代理）")
            self.assertEqual(sum(m["eligible"] for m in t["model_stats"]), t["req_eligible"])
            self.assertEqual(sum(m["output_tokens"] for m in t["model_stats"]), t["speed_output_tokens"])
            self.assertEqual(sum(m["gen_ms"] for m in t["model_stats"]), t["speed_gen_ms"],
                             "各模型分子分母之和＝轮级分子分母（同一条有效请求流）")

    def test_recent_model_stats_merge_pool_turns_and_subagent(self):
        """范围级 model_stats＝轮池入选轮的按模型合计（不多扫一行）：与夹具逐条累加逐值相等、
        按请求数降序再按身份键；仅子代理身份（确认归属）进最新轮；同名不同供应商是两行。"""
        db = self.use_db("models:10:x")
        data = self._recent(fx.SID["models"])
        self.assertIn("model_stats", data, "recent 信封带范围级 model_stats")
        self.assertNotIn("model_stats_truncated", data)
        got = self._by_key(data["model_stats"])
        want = self._expected(10, True)
        self.assertEqual(set(got), set(want), "身份集合与夹具一致（含子代理、同名双供应商、未知身份）")
        for key, (n, e, out, gen) in want.items():
            self.assertEqual((got[key]["requests"], got[key]["eligible"], got[key]["output_tokens"], got[key]["gen_ms"]),
                             (n, e, out, gen), key)
        order = [(m["requests"], repr((m["provider_id"], m["model_id"]))) for m in data["model_stats"]]
        self.assertEqual(order, sorted(order, key=lambda x: (-x[0], x[1])), "请求数降序、再按身份键")
        sub = got[(fx.MODELS_PROVIDER, "Model-03")]
        self.assertEqual((sub["requests"], sub["eligible"], sub["output_tokens"], sub["gen_ms"]), (2, 2, 600, 6000))
        latest = self._by_key(data["turns"][-1]["model_stats"])
        self.assertEqual(latest[(fx.MODELS_PROVIDER, "Model-03")]["requests"], 2, "仅子代理身份经确认归属进轮块")
        self.assertIn((fx.MODELS_PROVIDER_B, "Model-01"), got, "同名不同供应商是独立一行")
        self.assertIn(("", ""), got, "未知身份（空串）归自己一行，不丢")

    def test_snapshot_and_recent_agree_on_model_stats(self):
        db = self.use_db("models:5")
        recent = self._recent(fx.SID["models"])
        snap = zusage._perf_snapshot(self.ctx(), fx.SID["models"], self.TZ)["data"]
        self.assertEqual(recent["model_stats"], snap["model_stats"], "snapshot 与 recent 同一份口径")
        self.assertEqual(recent["last_model"], snap["last_model"])

    def test_last_model_is_latest_main_request_of_latest_turn(self):
        db = self.use_db("models:10:x")
        data = self._recent(fx.SID["models"])
        self.assertEqual(data["last_model"], {"provider_id": fx.MODELS_PROVIDER_B, "model_id": "Model-01"},
                         "最新轮最后一条主请求（不是子代理、不是最快模型）")
        # 没有完成轮的会话：退回 latest_request 的身份；没有任何请求：null
        cover = zusage._perf_recent(self.ctx(), fx.SID["cover"], self.TZ)["data"]
        self.assertEqual(cover["turns"], [])
        self.assertEqual(cover["last_model"], {"provider_id": fx.PROVIDER, "model_id": fx.COVER})
        self.assertEqual(cover["model_stats"], [])
        aux = zusage._perf_recent(self.ctx(), fx.SID["scale"], self.TZ)["data"]
        self.assertIsNone(aux["last_model"])
        self.assertEqual(aux["model_stats"], [])

    def test_turn_block_model_stats_cover_only_rows_read(self):
        """轮被读取预算截断时：model_stats 只覆盖传进来的行（与轮级分子分母同一集合）。"""
        plan = fx._models_plan(5, False)
        rows = [r for r in plan["requests"] if r["turn_id"] == plan["latest_turn"]]
        turn = [t for t in plan["turns"] if t["turn_id"] == plan["latest_turn"]][0]
        full = zusage._perf_turn_block(turn, rows, [], frozenset())
        part = zusage._perf_turn_block(turn, rows[:1], [], frozenset())
        self.assertEqual(sum(m["output_tokens"] for m in full["model_stats"]), full["speed_output_tokens"])
        self.assertEqual(sum(m["gen_ms"] for m in part["model_stats"]), part["speed_gen_ms"])
        self.assertEqual(sum(m["requests"] for m in part["model_stats"]), 1)

    def test_model_stats_fold_and_range_cap(self):
        """单轮 >12 个身份折入 other 并标 model_stats_folded；范围级 >50 组折入 other 并标
        model_stats_truncated（夹具 68 个身份实测）。"""
        out, folded = zusage._perf_model_stats_out({("p", "m%02d" % i): [i + 1, i, 10 * (i + 1), 1000] for i in range(13)}, 12)
        self.assertTrue(folded)
        self.assertEqual(len(out), 13, "12 组＋other")
        self.assertEqual(out[-1]["provider_id"], None)
        self.assertEqual(out[-1]["model_id"], "other")
        self.assertEqual(out[-1]["requests"], 1, "请求数最少的第 13 组折入 other")
        db = self.use_db("models:65:x")
        data = self._recent(fx.SID["models"])
        self.assertTrue(data["model_stats_truncated"])
        self.assertEqual(len(data["model_stats"]), 51, "50 组＋other")
        other = data["model_stats"][-1]
        self.assertEqual((other["provider_id"], other["model_id"]), (None, "other"))
        kept_min = min(m["requests"] for m in data["model_stats"][:-1])
        self.assertGreaterEqual(kept_min, 3, "留下的都是请求数最多的组（夹具里每组 ≥3 条，最快模型 2 条）")
        want = self._expected(65, True)
        self.assertEqual(sum(m["requests"] for m in data["model_stats"]), sum(v[0] for v in want.values()),
                         "折并不丢请求数")
        # 单轮折并在真实路径上：给第一个历史轮再插 13 个单请求身份（落在该轮墙钟内）
        con = sqlite3.connect(str(db))
        base, end = con.execute("select started_at, completed_at from turn_usage where session_id = ?"
                                " and turn_id = 'turn_models_00'", (fx.SID["models"],)).fetchone()
        for i in range(13):
            st = base + 5000 + i * 6000
            self.assertLess(st + 4500, end, "插入行必须落在轮墙钟内")
            con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id, query_source,"
                        " provider_id, model_id, status, started_at, first_token_at, completed_at, output_tokens)"
                        " values (?,?,?,?,?,?,?,?,?,?,?,?)",
                        ("zx%02d" % i, "lr-zx%02d" % i, fx.SID["models"], "turn_models_00", "main_turn",
                         fx.MODELS_PROVIDER, "Model-z%02d" % i, "completed", st, st + 500, st + 4500, 400))
        con.commit()
        con.close()
        turns = {t["turn_id"]: t for t in self._recent(fx.SID["models"])["turns"]}
        blk = turns["turn_models_00"]
        self.assertTrue(blk["model_stats_folded"])
        self.assertEqual(len(blk["model_stats"]), 13)
        self.assertEqual(sum(m["requests"] for m in blk["model_stats"]), sum(m["n"] for m in blk["models"]),
                         "折并后 requests 总数不变")


if __name__ == "__main__":
    unittest.main()
