# -*- coding: utf-8 -*-
"""RaxBox Performance P2 指标纯函数（A04，冻结 §3 / specs §5，T09）。

对账基准（接口冻结 §3，specs/raxbox-performance.md §5）：
- tests/helpers/perf_scenarios.json 的手算期望逐值断言（浮点 1e-9）；
- 与旧出口交叉对账：turn_weighted 上 _perf_weighted_tps 必须等于 zusage.py 旧出口
  _speed_segments 该会话第一个速度段（legacy_golden.session_a.speed_segs0 = 166.666…）；
  turn_weighted／turn_parallel／turn_mixed 三轮：请求与工具的叶子跨度直接喂
  _perf_intervals，exclusive_ms 的六个桶与既有 _perf_composition 在同一批跨度上的
  输出逐值相等（P1 冻结 §1.3 的手算桶值由 tests/test_perf_query.py 钉住）。
- JS 镜像（src/overlay/05-perf-metrics.js）的逐值对账在 tests/perf-metrics.test.cjs，
  两边各自与同一份 scenarios 对账，不做跨语言字符串比较。

全部合成数据（tests/helpers/perf_fixture.py），不读真实用户库。
运行：python3 -B -m unittest tests.test_perf_metrics
"""
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tests.helpers import perf_fixture as fx  # noqa: E402
from tests.helpers.py_test_support import load_module  # noqa: E402

zusage = load_module("perf_metrics_zusage", REPO / "zusage.py")
SCN = fx.scenarios()

SIX_BUCKETS = ("generation", "waiting", "tool", "other", "overlap", "unknown")
INTERVAL_ONLY_BUCKETS = ("thinking", "subagent", "approval")


def weighted_rows(case_rows):
    """scenario 的 weighted.requests → _perf_request_metrics 形状的行（只带消费字段）。"""
    return [{"eligible": r["eligible"], "output_tokens": r["out"], "gen_ms": r["ms"],
             "ineligible_reason": None if r["eligible"] else "missing_generation_window"}
            for r in case_rows]


class MetricShapeTests(unittest.TestCase):
    """_perf_metric：统一指标形状（冻结 §2.3 <metric>），缺失显式 None。"""

    def test_shape_and_default_reason(self):
        self.assertEqual(
            zusage._perf_metric(122.0, "tok/s", "derived_token_window", 1, "derived"),
            {"value": 122.0, "unit": "tok/s", "method": "derived_token_window", "n": 1,
             "accuracy": "derived", "reason": None})
        self.assertEqual(
            zusage._perf_metric(None, "ms", "unavailable", 0, "unavailable", "no_samples"),
            {"value": None, "unit": "ms", "method": "unavailable", "n": 0,
             "accuracy": "unavailable", "reason": "no_samples"})


class WeightedTpsTests(unittest.TestCase):
    """加权速度：Σ分子÷Σ分母，绝不平均各条 tps。"""

    def test_scenario_weighted(self):
        want = SCN["weighted"]["expected"]
        got = zusage._perf_weighted_tps(weighted_rows(SCN["weighted"]["requests"]))
        self.assertAlmostEqual(got["value"], want["tps"], places=9)
        self.assertEqual(got["eligible"], want["eligible"])
        self.assertEqual(got["total"], want["total"])
        self.assertEqual(got["excluded_by_reason"], want["excluded_by_reason"])
        self.assertEqual({k: got[k] for k in ("n", "unit", "method", "accuracy", "reason")},
                         {"n": 3, "unit": "tok/s", "method": "derived_token_window",
                          "accuracy": "derived", "reason": None})

    def test_is_sum_ratio_not_mean_of_rows(self):
        """1000/10s＋1000/2s＋300/10s → 104.545…；各条 tps 的平均是 210，必须是后者的错值。"""
        got = zusage._perf_weighted_tps(weighted_rows(SCN["weighted"]["requests"]))["value"]
        self.assertAlmostEqual(got, 104.54545454545455, places=9)
        self.assertNotAlmostEqual(got, 210.0, places=6)

    def test_all_ineligible_is_unavailable_not_zero(self):
        rows = [{"eligible": False, "output_tokens": 0, "gen_ms": None,
                 "ineligible_reason": "not_completed"}] * 3
        got = zusage._perf_weighted_tps(rows)
        self.assertIsNone(got["value"])
        self.assertEqual(got["reason"], "no_samples")
        self.assertEqual(got["accuracy"], "unavailable")
        self.assertEqual((got["eligible"], got["n"], got["total"]), (0, 0, 3))
        self.assertEqual(got["excluded_by_reason"], {"not_completed": 3})

    def test_empty_rows(self):
        got = zusage._perf_weighted_tps([])
        self.assertIsNone(got["value"])
        self.assertEqual((got["reason"], got["eligible"], got["total"]), ("no_samples", 0, 0))

    def test_non_finite_eligible_row_not_trusted(self):
        """eligible 行上非有限的 output/gen 不认（不悄悄当 0，也不让它污染分子分母）。"""
        rows = weighted_rows(SCN["weighted"]["requests"])
        rows.append({"eligible": True, "output_tokens": float("inf"), "gen_ms": 5000,
                     "ineligible_reason": None})
        rows.append({"eligible": True, "output_tokens": 100, "gen_ms": float("nan"),
                     "ineligible_reason": None})
        got = zusage._perf_weighted_tps(rows)
        self.assertAlmostEqual(got["value"], 104.54545454545455, places=9)
        self.assertEqual(got["excluded_by_reason"]["non_finite"], 2)
        self.assertEqual((got["eligible"], got["total"]), (3, 6))


class PercentilesTests(unittest.TestCase):
    """最近秩分位组：不排序、不去重（调用方给有序样本），门槛不足显式不可用。"""

    def test_nearest_rank_scenarios(self):
        for case in SCN["nearest_rank"]:
            gates = dict.fromkeys(case["expected"], 1)   # 这组只验秩数学，门槛放行由调用方控制
            got = zusage._perf_percentiles(case["samples"], gates)
            for key, want in case["expected"].items():
                self.assertEqual(got[key]["value"], want, (key, case["samples"]))
            if not case["samples"]:
                self.assertEqual(got["p50"]["reason"], "no_samples")

    def test_default_gates_on_ttft_gradient(self):
        """n=30：p50（门 10）2400、p90（门 30）3600、p95（门 100）不可用。"""
        g = SCN["ttft_gradient"]
        got = zusage._perf_percentiles([g["first_ms"] + i * g["step_ms"] for i in range(g["n"])])
        self.assertAlmostEqual(got["p50"]["value"], g["expected"]["p50"], places=9)
        self.assertAlmostEqual(got["p90"]["value"], g["expected"]["p90"], places=9)
        self.assertIsNone(got["p95"]["value"])
        self.assertEqual(got["p95"]["reason"], g["expected"]["p95_reason"])
        self.assertEqual(got["p50"]["n"], g["n"])

    def test_default_gate_p90_blocks_small_samples(self):
        """p90 缺省门 30：n=15 不足 → 不可用（把门改成 10 该用例即红）。"""
        got = zusage._perf_percentiles(list(range(15)))
        self.assertIsNone(got["p90"]["value"])
        self.assertEqual(got["p90"]["reason"], "insufficient_samples")
        self.assertEqual(got["p50"]["value"], 7)   # p50 门 10，15≥10 → 第 ceil(7.5)=8 个 = 7

    def test_no_sort_no_dedup(self):
        """不排序：直接按调用方给的序取秩（[5,1,9] 的第 2 个是 1，不是排序后的 5）；
        不去重：重复样本占秩（[1,1,2,2] 的 p50 是第 2 个 = 1，n 仍是 4）。"""
        self.assertEqual(zusage._perf_percentiles([5, 1, 9], {"p50": 1})["p50"]["value"], 1)
        got = zusage._perf_percentiles([1, 1, 2, 2], {"p50": 1})["p50"]
        self.assertEqual((got["value"], got["n"]), (1, 4))

    def test_non_finite_filtered_before_ranking(self):
        got = zusage._perf_percentiles([1, 2, float("nan"), 4, float("inf")], {"p50": 1})
        self.assertEqual((got["p50"]["value"], got["p50"]["n"]), (2, 3))


class IntervalsScenarioTests(unittest.TestCase):
    """parallel／mixed 手算场景：区间量、互斥九桶与覆盖计数逐值对账。"""

    def test_scenarios_parallel_and_mixed(self):
        for key in ("parallel", "mixed"):
            case = SCN[key]
            got = zusage._perf_intervals(case["spans"], tuple(case["wall_ms"]))
            want = case["expected"]
            self.assertEqual(got["wall_ms"], want["wall"], key)
            self.assertEqual(got["working_ms"], want["working"], key)
            self.assertEqual(got["active_ms"], want["active"], key)
            self.assertEqual(got["overlap_ms"], want["overlap"], key)
            self.assertAlmostEqual(got["concurrency"], want["concurrency"], places=9, msg=key)
            self.assertEqual(got["peak_concurrency"], want["peak"], key)
            for bucket, value in want["exclusive"].items():
                self.assertEqual(got["exclusive_ms"][bucket], value, (key, bucket))
            if "unknown" in want:   # parallel 把 unknown 钉在顶层；mixed 只钉在 exclusive 里
                self.assertEqual(got["exclusive_ms"]["unknown"], want["unknown"], key)
            self.assertEqual(sum(got["exclusive_ms"].values()), want["wall"], key)
            self.assertEqual(got["coverage"], {"eligible": len(case["spans"]), "total": len(case["spans"]),
                                               "containers": 0, "clipped": 0, "excluded_by_reason": {},
                                               "partial": False, "wall_missing": False}, key)

    def test_matches_perf_composition_on_scenarios(self):
        """同一批跨度上，六个既有桶与 _perf_composition 逐值相等；追踪-only 桶恒 0。"""
        for key in ("parallel", "mixed"):
            case = SCN[key]
            wall = tuple(case["wall_ms"])
            comp = zusage._perf_composition(case["spans"], wall)
            got = zusage._perf_intervals(case["spans"], wall)
            for bucket in SIX_BUCKETS:
                self.assertEqual(got["exclusive_ms"][bucket], comp[bucket], (key, bucket))
            for bucket in INTERVAL_ONLY_BUCKETS:
                self.assertEqual(got["exclusive_ms"][bucket], 0, (key, bucket))


class IntervalsCounterexampleTests(unittest.TestCase):
    """负值哨兵、反向、重复 id、缺端点、容器、越界裁剪、墙钟缺失——逐因排除或降级。"""

    def test_wall_missing_degrades_without_guessing(self):
        spans = [{"id": "a", "category": "generation", "start": 0, "end": 8000}]
        got = zusage._perf_intervals(spans, None)
        self.assertIsNone(got["wall_ms"])
        self.assertEqual(got["working_ms"], 8000)   # working 照给（未裁剪原时长）
        for key in ("active_ms", "overlap_ms", "concurrency", "peak_concurrency"):
            self.assertIsNone(got[key], key)
        self.assertEqual(set(got["exclusive_ms"].values()), {0})
        self.assertTrue(got["coverage"]["wall_missing"])
        self.assertTrue(got["coverage"]["partial"])
        self.assertEqual(got["coverage"]["eligible"], 1)

    def test_negative_sentinel_excluded(self):
        got = zusage._perf_intervals([
            {"id": "n1", "category": "tool", "start": -1, "end": 500},
            {"id": "n2", "category": "tool", "start": 0, "end": -1},
        ], (0, 1000))
        self.assertEqual(got["coverage"]["excluded_by_reason"], {"negative_span": 2})
        self.assertTrue(got["coverage"]["partial"])
        self.assertEqual((got["coverage"]["eligible"], got["working_ms"]), (0, 0))
        self.assertEqual(got["exclusive_ms"]["unknown"], 1000)

    def test_inverted_span_excluded(self):
        got = zusage._perf_intervals([{"id": "x", "category": "tool", "start": 900, "end": 100}],
                                     (0, 1000))
        self.assertEqual(got["coverage"]["excluded_by_reason"], {"inverted_span": 1})
        self.assertEqual(got["exclusive_ms"]["unknown"], 1000)

    def test_duplicate_id_keeps_first_only(self):
        got = zusage._perf_intervals([
            {"id": "dup", "category": "generation", "start": 0, "end": 500},
            {"id": "dup", "category": "generation", "start": 500, "end": 1000},
        ], (0, 1000))
        self.assertEqual(got["coverage"]["excluded_by_reason"], {"duplicate_id": 1})
        self.assertEqual((got["coverage"]["eligible"], got["working_ms"]), (1, 500))
        self.assertEqual(got["exclusive_ms"]["generation"], 500)
        self.assertEqual(got["exclusive_ms"]["unknown"], 500)

    def test_missing_endpoint_excluded(self):
        got = zusage._perf_intervals([{"id": "m", "category": "tool", "start": 0, "end": None}],
                                     (0, 1000))
        self.assertEqual(got["coverage"]["excluded_by_reason"], {"missing_endpoint": 1})
        self.assertTrue(got["coverage"]["partial"])

    def test_container_not_counted_anywhere(self):
        leaf = {"id": "l", "category": "generation", "start": 0, "end": 1000}
        container = {"id": "t", "category": "turn", "start": 0, "end": 1000, "leaf": False}
        got = zusage._perf_intervals([leaf, container], (0, 1000))
        self.assertEqual(got["coverage"]["containers"], 1)
        self.assertEqual((got["coverage"]["eligible"], got["coverage"]["total"]), (1, 2))
        self.assertEqual((got["working_ms"], got["active_ms"]), (1000, 1000))
        self.assertEqual(got["exclusive_ms"]["generation"], 1000)   # 容器不产生第二路并发
        self.assertEqual(got["peak_concurrency"], 1)

    def test_partial_clip_counts_and_keeps_invariant(self):
        got = zusage._perf_intervals([{"id": "c", "category": "tool", "start": 50, "end": 150}],
                                     (0, 100))
        self.assertEqual(got["coverage"]["clipped"], 1)
        self.assertTrue(got["coverage"]["partial"])
        self.assertEqual(got["working_ms"], 100)   # working 用未裁剪原时长（可以大于墙钟）
        self.assertEqual(got["active_ms"], 50)
        self.assertEqual((got["exclusive_ms"]["tool"], got["exclusive_ms"]["unknown"]), (50, 50))
        self.assertEqual(sum(got["exclusive_ms"].values()), 100)

    def test_outside_wall_excluded(self):
        got = zusage._perf_intervals([
            {"id": "o1", "category": "tool", "start": 0, "end": 50},
            {"id": "o2", "category": "tool", "start": 100, "end": 200},
            {"id": "in", "category": "tool", "start": 50, "end": 100},
        ], (50, 100))
        self.assertEqual(got["coverage"]["excluded_by_reason"], {"outside_wall": 2})
        self.assertEqual((got["coverage"]["eligible"], got["active_ms"]), (1, 50))

    def test_touching_spans_no_overlap_and_no_peak(self):
        """首尾相接不算重叠、不抬峰值（先结束后开始）；并发 = Σ裁剪时长 ÷ wall。"""
        got = zusage._perf_intervals([
            {"id": "a", "category": "generation", "start": 0, "end": 1000},
            {"id": "b", "category": "waiting", "start": 1000, "end": 2000},
        ], (0, 2000))
        self.assertEqual(got["overlap_ms"], 0)
        self.assertEqual(got["peak_concurrency"], 1)
        self.assertEqual((got["exclusive_ms"]["generation"], got["exclusive_ms"]["waiting"]), (1000, 1000))
        self.assertEqual(got["exclusive_ms"]["overlap"], 0)
        self.assertAlmostEqual(got["concurrency"], 1.0, places=9)

    def test_same_category_overlap_still_counts_peak(self):
        """同类并存也计并发与峰值（active 是计数不是类目数）。"""
        got = zusage._perf_intervals(SCN["parallel"]["spans"], tuple(SCN["parallel"]["wall_ms"]))
        self.assertEqual(got["peak_concurrency"], 2)
        self.assertAlmostEqual(got["concurrency"], 1.5, places=9)

    def test_zero_length_span_is_eligible_but_contributes_nothing(self):
        got = zusage._perf_intervals([{"id": "z", "category": "tool", "start": 100, "end": 100}],
                                     (0, 200))
        self.assertEqual((got["coverage"]["eligible"], got["working_ms"], got["active_ms"]), (1, 0, 0))
        self.assertEqual(got["exclusive_ms"]["unknown"], 200)

    def test_degenerate_wall_not_repaired(self):
        """hi≤lo：不修不猜——区间量全 None、桶全 0、working 照给、partial 置真。"""
        spans = [{"id": "a", "category": "generation", "start": 0, "end": 100}]
        got = zusage._perf_intervals(spans, (5, 5))
        self.assertEqual(got["wall_ms"], 0)
        self.assertIsNone(got["active_ms"])
        self.assertEqual((got["working_ms"], got["coverage"]["eligible"]), (100, 1))
        self.assertEqual(set(got["exclusive_ms"].values()), {0})
        self.assertTrue(got["coverage"]["partial"])
        self.assertFalse(got["coverage"]["wall_missing"])


class ReliabilityTests(unittest.TestCase):
    """终态比例：分母＝completed+error+cancelled；running/unknown 只进排除量。"""

    def test_scenario_reliability(self):
        want = SCN["reliability"]
        db = want["from_db"]
        counts = {"completed": db["completed"], "error": db["failed"], "cancelled": db["cancelled"],
                  "running": 0, "unknown": 0}
        got = zusage._perf_reliability(counts)
        self.assertEqual(got["denominator"], want["expected"]["denominator"])
        self.assertAlmostEqual(got["success"], want["expected"]["success"], places=9)
        self.assertAlmostEqual(got["failure"], want["expected"]["failure"], places=9)
        self.assertAlmostEqual(got["cancel"], want["expected"]["cancel"], places=9)
        self.assertEqual((got["excluded"], got["attempts"]), (0, None))
        self.assertEqual(got["accuracy"], "derived")

    def test_scenario_with_live_excluded(self):
        want = SCN["reliability_with_live"]
        got = zusage._perf_reliability({"completed": want["completed"], "error": want["failed"],
                                        "cancelled": want["cancelled"], "running": want["running"],
                                        "unknown": want["unknown"]})
        self.assertEqual(got["denominator"], want["expected"]["denominator"])   # running 不进分母
        self.assertAlmostEqual(got["success"], 0.8, places=9)
        self.assertEqual(got["excluded"], want["expected"]["excluded"])
        self.assertEqual(got["excluded_by_reason"], {"running": 1, "unknown": 1})
        self.assertIsNone(got["reason"])

    def test_denominator_zero_is_no_known_terminal(self):
        for counts in ({}, {"running": 3, "unknown": 2}):
            with self.subTest(counts=counts):
                got = zusage._perf_reliability(counts)
                self.assertEqual(got["denominator"], 0)
                for key in ("success", "failure", "cancel"):
                    self.assertIsNone(got[key], key)
                self.assertEqual(got["accuracy"], "unavailable")
                self.assertEqual(got["reason"], "no_known_terminal")

    def test_non_numeric_counts_not_recognized(self):
        """字符串数字与非有限数不认（当 0），不让 "8" 冒充 8 个完成。"""
        got = zusage._perf_reliability({"completed": "8", "error": float("nan"), "cancelled": True})
        self.assertEqual(got["denominator"], 0)
        self.assertEqual(got["reason"], "no_known_terminal")


class RetryRatioTests(unittest.TestCase):
    """重试占比：retry_count None（未知）不当 0，不进 known 分母。"""

    def test_known_and_unknown_split(self):
        rows = [{"retry_count": 0}, {"retry_count": 1}, {"retry_count": 2}, {"retry_count": None}]
        got = zusage._perf_retry_ratio(rows)
        self.assertAlmostEqual(got["value"], 2 / 3, places=9)
        self.assertEqual((got["with_retries"], got["known"], got["unknown"]), (2, 3, 1))
        self.assertEqual(got["unit"], "ratio")

    def test_all_unknown_is_unavailable(self):
        got = zusage._perf_retry_ratio([{"retry_count": None}, {}])
        self.assertIsNone(got["value"])
        self.assertEqual((got["known"], got["unknown"], got["reason"]), (0, 2, "no_samples"))
        self.assertEqual(got["accuracy"], "unavailable")

    def test_negative_and_non_finite_are_unknown(self):
        got = zusage._perf_retry_ratio([{"retry_count": -1}, {"retry_count": float("nan")},
                                        {"retry_count": "1"}])
        self.assertEqual((got["known"], got["unknown"]), (0, 3))


class TaskThroughputTests(unittest.TestCase):
    """任务吞吐：总有效输出 ÷ 墙钟，标签带回是否含子代理。"""

    def test_value_and_label(self):
        got = zusage._perf_task_throughput(900, 1000, False)
        self.assertAlmostEqual(got["value"], 900.0, places=9)
        self.assertFalse(got["includes_subagents"])
        self.assertEqual((got["unit"], got["method"], got["accuracy"]),
                         ("tok/s", "derived_token_window", "derived"))
        self.assertTrue(zusage._perf_task_throughput(900, 1000, True)["includes_subagents"])

    def test_unavailable_without_output_or_wall(self):
        for out, wall in ((None, 1000), (900, 0), (900, -5), (900, None), (float("nan"), 1000)):
            with self.subTest(out=out, wall=wall):
                got = zusage._perf_task_throughput(out, wall, False)
                self.assertIsNone(got["value"])
                self.assertEqual(got["reason"], "no_samples")
                self.assertEqual(got["accuracy"], "unavailable")


class FixtureCase(unittest.TestCase):
    """合成夹具（full 变体）+ 只读连接；搭法与 tests/test_perf_query.py 的 EnvCase 同款。"""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="perf-metrics-"))
        self.db = fx.build(self.dir / "full", "full")
        import sqlite3
        self.con = sqlite3.connect(zusage._ro_db_uri(self.db), uri=True)
        self.con.row_factory = sqlite3.Row
        self.addCleanup(self.con.close)
        self.addCleanup(self._rm_dir)

    def _rm_dir(self):
        import shutil
        shutil.rmtree(str(self.dir), ignore_errors=True)

    def covers(self):
        return zusage._provider_first_token_cover_rules(self.con)


class LegacyCrossCheckTests(FixtureCase):
    """与旧出口/既有扫线交叉对账（冻结 §3 的两道对账）。"""

    def test_weighted_tps_equals_legacy_speed_segs0(self):
        """口径：旧出口 _speed_segments 按 turn_id 聚合 completed 的 main 请求（query_source
        NULL/main_turn），轮内 v = Σvalid_out ÷ Σ(valid_ms/1000)，valid = output>0 且
        _row_gen_ms 窗口落在 [200ms, 1h)；升序返回，第一段是最早完成的轮。加权纯函数在
        同一批行（该轮请求行 → _perf_request_metrics）上必须逐值相等：w1 1000/10s＋
        w2 1000/2s＋w3 300/10s（2026-12-18 起缺首字回退 started 窗）→ 2300/22s = 104.545…。"""
        covers = self.covers()
        segs = zusage._speed_segments(self.con, fx.SID["a"], covers)
        golden = SCN["legacy_golden"]["session_a"]
        self.assertTrue(segs)
        self.assertAlmostEqual(segs[0]["v"], golden["speed_segs0"], places=9)
        all_rows = [dict(r) for r in self.con.execute(
            "select * from model_usage where session_id=? and turn_id is not null", (fx.SID["a"],))]
        by_turn = {}
        for row in all_rows:
            by_turn.setdefault(row["turn_id"], []).append(row)
        # 第一段的 t 是轮内最后完成时间：按它找到对应的轮（不硬编码轮 id，防排序假设漂移）
        target = [tid for tid, rows in by_turn.items()
                  if max(r["completed_at"] for r in rows) == segs[0]["t"]]
        self.assertEqual(len(target), 1)
        metrics = [zusage._perf_request_metrics(r, covers) for r in by_turn[target[0]]]
        got = zusage._perf_weighted_tps(metrics)
        self.assertAlmostEqual(got["value"], segs[0]["v"], places=9)
        self.assertEqual(got["excluded_by_reason"], {})
        self.assertEqual((got["eligible"], got["total"], segs[0]["n"]), (3, 3, 3))

    def test_intervals_match_composition_on_fixture_turns(self):
        """三轮：请求与工具的叶子跨度直接喂 _perf_intervals，六个桶与 _perf_composition
        在同一批跨度上逐值相等（跨度构造与 tests/test_perf_query.py 的 P1 用例同款路径：
        等待 [start, first_token)（仅首字晚于开始）+ 生成 [窗口起点, completed_at) + 工具墙钟）。"""
        covers = self.covers()
        sid = fx.SID["a"]
        # Σ裁剪时长：weighted = 等待 2×1000＋生成 10000+2000+10000（w3 无首字回退 started 窗；
        # ask/err 两工具整段越界被排除，不进并发分母）；parallel = 2×15000；
        # mixed = 生成 8000＋工具 [5000,12000) 的 7000
        for turn_id, want_peak, want_conc in (("turn_weighted", 1, 24000 / 30000),
                                              ("turn_parallel", 2, 30000 / 20000),
                                              ("turn_mixed", 2, 15000 / 15000)):
            turn = dict(self.con.execute("select * from turn_usage where session_id=? and turn_id=?",
                                         (sid, turn_id)).fetchone())
            spans = []
            for r in self.con.execute("select * from model_usage where session_id=? and turn_id=?"
                                      " order by completed_at", (sid, turn_id)):
                row = dict(r)
                st, ft = row["started_at"], row["first_token_at"]
                if ft is not None and st is not None and ft > st:
                    spans.append({"category": "waiting", "start": st, "end": ft})
                gen = zusage._row_gen_ms(row, covers)
                if gen is not None:
                    spans.append({"category": "generation", "start": row["completed_at"] - gen,
                                  "end": row["completed_at"]})
            for r in self.con.execute("select * from tool_usage where session_id=? and turn_id=?"
                                      " and completed_at is not null", (sid, turn_id)):
                spans.append({"category": "tool", "start": r["started_at"], "end": r["completed_at"]})
            wall = (turn["started_at"], turn["completed_at"])
            comp = zusage._perf_composition(spans, wall)
            got = zusage._perf_intervals(spans, wall)
            for bucket in SIX_BUCKETS:
                self.assertEqual(got["exclusive_ms"][bucket], comp[bucket], (turn_id, bucket))
            for bucket in INTERVAL_ONLY_BUCKETS:
                self.assertEqual(got["exclusive_ms"][bucket], 0, (turn_id, bucket))
            self.assertEqual(sum(got["exclusive_ms"].values()), wall[1] - wall[0], turn_id)
            self.assertEqual(got["peak_concurrency"], want_peak, turn_id)
            self.assertAlmostEqual(got["concurrency"], want_conc, places=9, msg=turn_id)

    def test_turn_weighted_intervals_coverage_reports_outside_tools(self):
        """turn_weighted 的两条工具行（ask/err）越出轮墙钟：_perf_composition 靠裁剪静默跳过，
        追踪契约的 intervals 显式计 outside_wall 并置 partial——六桶仍与 composition 相等。"""
        covers = self.covers()
        sid = fx.SID["a"]
        turn = dict(self.con.execute("select * from turn_usage where session_id=? and turn_id=?",
                                     (sid, "turn_weighted")).fetchone())
        spans = [{"category": "tool", "start": turn["started_at"] + 31000,
                  "end": turn["started_at"] + 31000 + 180000}]
        wall = (turn["started_at"], turn["completed_at"])
        got = zusage._perf_intervals(spans, wall)
        self.assertEqual(got["coverage"]["excluded_by_reason"], {"outside_wall": 1})
        self.assertTrue(got["coverage"]["partial"])
        self.assertEqual(got["exclusive_ms"]["unknown"], turn["completed_at"] - turn["started_at"])
        self.assertEqual(zusage._perf_composition(spans, wall),
                         {"generation": 0, "waiting": 0, "tool": 0, "other": 0, "overlap": 0,
                          "unknown": 30000})


if __name__ == "__main__":
    unittest.main()
