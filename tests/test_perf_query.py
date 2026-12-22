# -*- coding: utf-8 -*-
"""RaxBox Performance P1 数据层：ReadSession.read 与 `zusage.py perf caps/snapshot`。

对账基准（接口冻结 §1，specs/raxbox-performance.md §5/§6）：
- 夹具上的手算期望逐字段钉死（tests/helpers/perf_fixture.py + perf_scenarios.json）；
- 与旧出口交叉对账：snapshot 的 latest_request.tps 必须等于 `zusage.py json` 的 last.tps；
- 严格只读链：perf 只走 default_context + open_context（strict ro、无回退），
  把 legacy _open_ro 打成「一调用就抛」的桩后 perf 照常出数。

全部合成数据；子进程用最小环境与临时 HOME，不读个人配置、不联网。
运行：python3 -B -m unittest tests.test_perf_query
"""
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tests.helpers import perf_fixture as fx  # noqa: E402
from tests.helpers.py_test_support import load_module  # noqa: E402

zusage = load_module("perf_query_zusage", REPO / "zusage.py")

SIX_ZERO = {"generation": 0, "waiting": 0, "tool": 0, "other": 0, "overlap": 0, "unknown": 0}


def six(exclusive):
    """场景期望的互斥分桶 → 六桶全量（缺桶补 0）。"""
    out = dict(SIX_ZERO)
    out.update(exclusive)
    return out


class EnvCase(unittest.TestCase):
    """临时目录 + 进程内库路径隔离（zusage.DB_PATH 模块量 + env 双钉，退出恢复）。"""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="perf-query-"))
        self.home = Path(tempfile.mkdtemp(prefix="perf-query-home-"))
        self.addCleanup(lambda: os.environ.pop("ZCODE_SESSION_DB_PATH", None))
        self.addCleanup(lambda: os.environ.pop("ZUSAGE_WORKBUDDY_DB", None))

    def tearDown(self):
        import shutil
        shutil.rmtree(str(self.dir), ignore_errors=True)
        shutil.rmtree(str(self.home), ignore_errors=True)

    # ---- 进程内 ----
    def use_db(self, variant):
        db = fx.build(self.dir / variant.replace(":", "-"), variant)
        self._saved_dbpath = zusage.DB_PATH
        zusage.DB_PATH = db
        os.environ["ZCODE_SESSION_DB_PATH"] = str(db)
        self.addCleanup(setattr, zusage, "DB_PATH", self._saved_dbpath)
        return db

    def caps(self, host="zcode"):
        return zusage._perf_caps(zusage.default_context(host))

    def ro_con(self, db):
        con = sqlite3.connect(zusage._ro_db_uri(db), uri=True)   # 只读 URI 一律经 zusage._ro_db_uri
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        return con

    # ---- 子进程（真实 CLI）----
    def run_cli(self, db, *args, extra_env=None):
        env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP") if k in os.environ}
        env.update(ZCODE_SESSION_DB_PATH=str(db), HOME=str(self.home), USERPROFILE=str(self.home))
        if extra_env:
            env.update(extra_env)
        out = subprocess.run([sys.executable, "-B", str(REPO / "zusage.py"), *args], capture_output=True,
                             encoding="utf-8", env=env, stdin=subprocess.DEVNULL, timeout=60)
        return out


class PerfReadSessionReadTests(EnvCase):
    """ReadSession.read：只读 SELECT/WITH、参数绑定、可选上限、已关闭拒绝。"""

    def setUp(self):
        super().setUp()
        self.db = self.use_db("full")
        self.session = zusage.open_context(zusage.default_context("zcode"))
        self.addCleanup(self.session.close)

    def test_read_returns_dicts_with_bound_params(self):
        rows = self.session.read("select id, output_tokens from model_usage where session_id = ?"
                                 " order by completed_at", (fx.SID["a"],))
        self.assertEqual([r["id"] for r in rows], ["w1", "w2", "w3", "p1", "p2", "m1", "live1"])
        self.assertTrue(all(isinstance(r, dict) for r in rows))

    def test_read_iter_streams_same_guard_and_limit(self):
        """read_iter 与 read 同守卫同口径：dict 行逐块产出、limit 是产出行上限、
        非法语句与已关闭一样拒绝。"""
        rows = list(self.session.read_iter("select id from model_usage order by completed_at"
                                           " limit 5", limit=3))
        self.assertEqual([r["id"] for r in rows], ["w1", "w2", "w3"])
        self.assertTrue(all(isinstance(r, dict) for r in rows))
        # 守卫在本调用帧立即执行（不等首次 next）——直接调用、不包 list()
        with self.assertRaises(ValueError):
            self.session.read_iter("delete from model_usage")
        self.session.close()
        with self.assertRaises(ValueError):
            self.session.read_iter("select 1 as a")

    def test_read_accepts_with_leading_comments_and_trailing_semicolon(self):
        self.assertEqual(self.session.read("  select 1 as a ;"), [{"a": 1}])
        self.assertEqual(self.session.read("-- 前导注释\nselect 2 as a"), [{"a": 2}])
        self.assertEqual(self.session.read("/* 块注释 */ select 3 as a"), [{"a": 3}])
        self.assertEqual(self.session.read("with t as (select 4 as a) select a from t"), [{"a": 4}])
        self.assertEqual(self.session.read("SELECT 5 AS A"), [{"A": 5}])

    def test_read_rejects_non_select_and_multi_statements(self):
        bad = [
            "insert into session default values",
            "update session set title = 'x'",
            "delete from session",
            "pragma table_info(session)",
            "attach database 'x.db' as x",
            "select 1 as a; select 2 as b",
            "select 1 as a; drop table session",
            "selectx 1",
            "sel",          # 截断关键字：必须 ValueError，不许落进 sqlite 报错
            "selecting",    # select + 标识符字符：不是 SELECT 语句
        ]
        for sql in bad:
            with self.subTest(sql=sql):
                with self.assertRaises(ValueError):
                    self.session.read(sql)

    def test_read_end_scanner_skips_quotes_and_comments(self):
        """结束符只认字符串与注释之外的分号：带尾分号的多语句在语句层就拒（旧实现取最后
        一处分号，「select 1; drop table t;」被截成两条交给驱动，只靠驱动的单语句限制
        兜底）；分号在字符串里不误拒；未闭合的注释与字符串也拒。被拒的语句一条都没执行。"""
        self.assertEqual(self.session.read("select ';' as a"), [{"a": ";"}])
        self.assertEqual(self.session.read('select 3 as "b;c"'), [{"b;c": 3}])
        self.assertEqual(self.session.read("select 1 as a /* ; */"), [{"a": 1}])
        self.assertEqual(self.session.read("select 2 as a -- ; 行注释到串尾"), [{"a": 2}])
        self.assertEqual(self.session.read("select 3 as a;  "), [{"a": 3}])
        before = self.session.read("select count(*) as n from session")[0]["n"]
        for sql in ("select 1; drop table session;", "select 1; select 2;", "select 1;;",
                    "select 1 /* 未闭合", "select '未闭合", "select `x", "select [y"):
            with self.subTest(sql=sql):
                with self.assertRaises(ValueError):
                    self.session.read(sql)
        self.assertEqual(self.session.read("select count(*) as n from session")[0]["n"], before)

    def test_read_rejects_closed_session(self):
        self.session.close()
        with self.assertRaises(ValueError):
            self.session.read("select 1 as a")

    def test_read_limit_validates_and_truncates(self):
        rows = self.session.read("select id from model_usage order by completed_at", (), 3)
        self.assertEqual(len(rows), 3)
        for limit in (0, -1, True, "3", 1.5):
            with self.subTest(limit=limit):
                with self.assertRaises(ValueError):
                    self.session.read("select 1 as a", (), limit)
        for params in ("x", {"a": 1}, 3, None):
            with self.subTest(params=params):
                with self.assertRaises(ValueError):
                    self.session.read("select 1 as a", params)

    def test_connection_stays_query_only(self):
        with self.assertRaises(sqlite3.OperationalError):
            self.session._con.execute(
                "insert into session (id, project_id, slug, directory, title, version, time_created,"
                " time_updated) values ('x', 'p', 's', 'd', 't', 'v', 1, 2)")


class PerfPureFunctionTests(unittest.TestCase):
    """纯函数：扫线分桶、最近秩、工具类别、单行请求指标（不触库）。"""

    def test_composition_matches_scenarios(self):
        sc = fx.scenarios()
        for name in ("parallel", "mixed"):
            case = sc[name]
            got = zusage._perf_composition(case["spans"], tuple(case["wall_ms"]))
            want = six(case["expected"]["exclusive"])
            self.assertEqual(got, want, name)
            self.assertEqual(sum(got.values()), case["expected"]["wall"], name + " 六桶之和=墙钟")

    def test_composition_clips_and_handles_empty(self):
        got = zusage._perf_composition([], (0, 100))
        self.assertEqual(got, six({"unknown": 100}))
        # 完全越出墙钟的跨度裁剪后为空：不贡献任何桶
        got = zusage._perf_composition([{"category": "tool", "start": 500, "end": 900}], (0, 100))
        self.assertEqual(got, six({"unknown": 100}))
        # 部分越界裁剪到墙钟内
        got = zusage._perf_composition([{"category": "generation", "start": -50, "end": 50}], (0, 100))
        self.assertEqual(got, six({"generation": 50, "unknown": 50}))
        # 同一时刻先结束后再开始：两段首尾相接不产生 overlap
        got = zusage._perf_composition(
            [{"category": "tool", "start": 0, "end": 50}, {"category": "tool", "start": 50, "end": 100}], (0, 100))
        self.assertEqual(got, six({"tool": 100}))

    def test_nearest_rank_matches_scenarios(self):
        for case in fx.scenarios()["nearest_rank"]:
            ordered = sorted(case["samples"])
            for key, want in case["expected"].items():
                self.assertEqual(zusage._perf_nearest_rank(ordered, int(key[1:])), want,
                                 (case["samples"], key))

    def test_ttft_gradient_p50_p90_and_p95_threshold(self):
        case = fx.scenarios()["ttft_gradient"]
        samples = sorted(case["first_ms"] + i * case["step_ms"] for i in range(case["n"]))
        self.assertEqual(zusage._perf_nearest_rank(samples, 50), case["expected"]["p50"])
        self.assertEqual(zusage._perf_nearest_rank(samples, 90), case["expected"]["p90"])
        # P95 至少 100 个样本：30 个不足，阈值版分位显式回 None（§5 样本门限）
        self.assertIsNone(zusage._perf_nearest_rank(samples, 95, min_n=100))
        self.assertIsNone(zusage._perf_nearest_rank(samples, 90, min_n=50))
        self.assertEqual(zusage._perf_nearest_rank(samples, 50, min_n=10), case["expected"]["p50"])

    def test_tool_class_whitelist(self):
        classify = zusage._perf_tool_class
        self.assertEqual(classify("Bash"), "terminal")
        self.assertEqual(classify("run_terminal_cmd"), "terminal")
        self.assertEqual(classify("Read"), "file")
        self.assertEqual(classify("apply_patch"), "file")
        self.assertEqual(classify("Grep"), "search")
        self.assertEqual(classify("WebSearch"), "search")
        self.assertEqual(classify("Skill"), "skill")
        for name in ("Agent", "TodoWrite", "mcp__server__tool", "TotallyUnknown", ""):
            self.assertEqual(classify(name), "other", name)

    def test_request_metrics_reason_priority_and_whitelist(self):
        base = {"id": "x", "status": "completed", "provider_id": fx.PROVIDER, "model_id": fx.FAST,
                "started_at": 0, "first_token_at": 100, "completed_at": 1000,
                "time_to_first_token_ms": 100, "output_tokens": 500, "reasoning_tokens": 0}
        covers = frozenset()
        m = zusage._perf_request_metrics(base, covers)
        self.assertEqual((m["eligible"], m["ineligible_reason"], m["window_from"]), (True, None, "first_token"))
        self.assertEqual((m["gen_ms"], m["tps"], m["method"], m["accuracy"]), (900, 555.6, "derived_token_window", "derived"))
        # WDA-412：无首字回退 started 窗的行，窗口方法如实标 start（此前误标 first_token，回退行被混进
        # 首字窗分组——ADR-P08：窗口方法入组键）。首字缺失、0、负值都算无首字。
        for ft in (None, 0, -1):
            fb = zusage._perf_request_metrics(dict(base, first_token_at=ft, time_to_first_token_ms=None), covers)
            self.assertEqual((fb["gen_ms"], fb["window_from"], fb["tps"], fb["ttft_ms"]), (1000, "start", 500.0, None), repr(ft))
        # 首字有效且非思考：仍是首字窗（900ms）
        self.assertEqual(zusage._perf_request_metrics(base, covers)["window_from"], "first_token")

        def reason(**kw):
            row = dict(base)
            row.update(kw)
            return zusage._perf_request_metrics(row, covers)["ineligible_reason"]

        # 优先序：missing_generation_window → generation_window_out_of_range → no_output → not_completed
        # （2026-12-18 起缺首字回退 started 窗：单缺首字不再是 missing_generation_window，
        #   要连 started_at 一起缺才无窗）
        self.assertEqual(reason(first_token_at=None, started_at=None, time_to_first_token_ms=None,
                                output_tokens=0, status="cancelled"), "missing_generation_window")
        self.assertEqual(reason(completed_at=10 ** 7, output_tokens=0, status="error"),
                         "generation_window_out_of_range")
        self.assertEqual(reason(output_tokens=0, status="error"), "no_output")
        self.assertEqual(reason(status="cancelled"), "not_completed")
        # ttft 只认 >0；error_type 白名单外的值归 unknown
        m2 = zusage._perf_request_metrics(dict(base, time_to_first_token_ms=0), covers)
        self.assertIsNone(m2["ttft_ms"])
        m3 = zusage._perf_request_metrics(dict(base, error_type="something_new"), covers)
        self.assertEqual(m3["error_type"], "unknown")
        m4 = zusage._perf_request_metrics(dict(base, error_type="rate_limited"), covers)
        self.assertEqual(m4["error_type"], "rate_limited")
        # 取消行：有窗口也不给 tps/method（接口冻结 §1.3 r9 口径）
        m5 = zusage._perf_request_metrics(dict(base, status="cancelled"), covers)
        self.assertEqual((m5["tps"], m5["method"], m5["accuracy"], m5["e2e_ms"]),
                         (None, "unavailable", "unavailable", 1000))

    def test_window_pool_keeps_latest_eligible_across_models(self):
        """趋势数据池（V4.1）：扫描行是新 → 旧，跨模型取最近 limit 条 eligible、按旧 →
        新返回；truncated = 窗口外还有 eligible 行，或扫描本身触顶。"""
        covers = frozenset()

        def make_rows():
            rows = [
                {"id": "new", "status": "completed", "provider_id": "p", "model_id": "m2",
                 "started_at": 30000, "first_token_at": 30100, "completed_at": 34000,
                 "time_to_first_token_ms": 100, "output_tokens": 400, "reasoning_tokens": 0},
                {"id": "bad", "status": "completed", "provider_id": "p", "model_id": "m2",
                 "started_at": None, "first_token_at": None, "completed_at": 25000,
                 "time_to_first_token_ms": None, "output_tokens": 100, "reasoning_tokens": 0},
                {"id": "mid", "status": "completed", "provider_id": "p", "model_id": "m1",
                 "started_at": 10000, "first_token_at": 10100, "completed_at": 14000,
                 "time_to_first_token_ms": 100, "output_tokens": 400, "reasoning_tokens": 0},
                {"id": "old", "status": "completed", "provider_id": "p", "model_id": "m1",
                 "started_at": 0, "first_token_at": 100, "completed_at": 4000,
                 "time_to_first_token_ms": 100, "output_tokens": 400, "reasoning_tokens": 0},
            ]
            return rows, [zusage._perf_request_metrics(r, covers) for r in rows]

        rows, ms = make_rows()
        pool, truncated = zusage._perf_window_pool(rows, ms, 2, False)
        self.assertEqual([r["id"] for r, _ in pool], ["mid", "new"], "无效行不占窗口，取最新 2 条")
        self.assertTrue(truncated, "窗口外还有 eligible 行")
        rows, ms = make_rows()
        pool, truncated = zusage._perf_window_pool(rows, ms, 3, False)
        self.assertEqual([r["id"] for r, _ in pool], ["old", "mid", "new"])
        self.assertFalse(truncated)
        rows, ms = make_rows()
        _, truncated = zusage._perf_window_pool(rows, ms, 10, True)
        self.assertTrue(truncated, "扫描触顶也置 truncated")

    def test_window_item_shape_and_first_token_guard(self):
        row = {"id": "x", "turn_id": None, "provider_id": "p", "model_id": "m",
               "status": "completed", "started_at": 0, "first_token_at": 100,
               "completed_at": 4100, "time_to_first_token_ms": 100, "output_tokens": 400,
               "reasoning_tokens": 0}
        item = zusage._perf_window_item(row, zusage._perf_request_metrics(row, frozenset()))
        self.assertEqual(item, {"id": "x", "at": 4100, "turn_id": None, "provider_id": "p",
                                "model_id": "m", "window_from": "first_token", "tps": 100.0,
                                "ttft_ms": 100, "gen_ms": 4000, "output_tokens": 400,
                                "e2e_ms": 4100, "first_token_at": 100})
        for bad in (0, -5, "x", None, float("nan"), float("inf")):
            row2 = dict(row, first_token_at=bad)
            item = zusage._perf_window_item(row2, zusage._perf_request_metrics(row2, frozenset()))
            self.assertIsNone(item["first_token_at"], bad)

    def test_asof_baseline_includes_self_excludes_future(self):
        # 12 个同组样本（1000ms 一步）：at 取最后样本的时刻 → 含自己 n=12，P50 出数
        samples = [(1000 + i * 1000, 100.0 + i, 500 + (i % 2)) for i in range(12)]
        got = zusage._perf_asof_baseline(13000, samples)
        self.assertEqual(got["n"], 12)
        self.assertEqual(got["tps_p50"], 105.0, "升序第 ceil(12·0.5)=6 个")
        self.assertEqual(got["ttft_p50"], 500)
        self.assertIsNone(got["ttft_p90"], "P90 需 ≥50 个首字值")
        # as-of 上界：该时刻之后才完成的样本绝不参与
        got = zusage._perf_asof_baseline(6000, samples)
        self.assertEqual(got, {"n": 6, "tps_p50": None, "ttft_p50": None, "ttft_p90": None})
        # 下界 at − 7 天：8 天前的样本不入窗口
        got = zusage._perf_asof_baseline(0, [(-8 * zusage._PERF_DAY_MS, 200.0, 100)]
                                         + [(0, 100.0, 100)] * 12)
        self.assertEqual(got["n"], 12, "8 天前的样本不进 7 天窗")
        self.assertEqual(got["tps_p50"], 100.0)
        # 首字值为空的样本计入 n 但不计入 ttft 样本
        got = zusage._perf_asof_baseline(0, [(0, 100.0, None)] * 12 + [(0, 100.0, 900)] * 3)
        self.assertEqual((got["n"], got["ttft_p50"]), (15, None))

    def test_baseline_group_plan_caps_and_spans(self):
        """组配额（V4.1）：按各组在窗口内最新一条请求的完成时刻、新的在前，只保留最近出现过的
        4 组，其余不查询（baseline 全空）——最新请求所在的组一定在配额内，被让出的是早就不
        再用的组；每组给出最早／最晚 at 作为查询窗口。"""
        def key(m):
            return ("p", m, "first_token", "main")

        # 各组最新时刻：m2=700、m5=600、m4=500、m3=400、m1=300（m1 最早出现，但也最早停用）
        pairs = [(key("m1"), 100), (key("m2"), 200), (key("m1"), 300), (key("m3"), 400),
                 (key("m4"), 500), (key("m5"), 600), (key("m2"), 700)]
        plan = zusage._perf_baseline_group_plan(pairs, 4)
        self.assertEqual(list(plan), [key("m2"), key("m5"), key("m4"), key("m3")])
        self.assertEqual((plan[key("m2")], plan[key("m5")]), ((200, 700), (600, 600)))
        self.assertNotIn(key("m1"), plan, "让出的是最新时刻最早的组，不是首次出现最晚的组")
        # 时刻相同的组按首次出现的先后；只留 1 组时留下的是最新请求所在的组
        self.assertEqual(list(zusage._perf_baseline_group_plan([(key("x"), 100), (key("y"), 100), (key("z"), 100)], 2)),
                         [key("x"), key("y")])
        self.assertEqual(list(zusage._perf_baseline_group_plan([(key("x"), 900), (key("y"), 800), (key("z"), 100)], 1)),
                         [key("x")], "只留 1 组：留下最新请求所在的组")


class PerfSnapshotFixtureTests(EnvCase):
    """接口冻结 §1.3 的手算对账（full／legacy_schema／empty 变体，进程内直调）。"""

    def test_session_a_latest_request(self):
        self.use_db("full")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["a"])
        self.assertTrue(snap["ok"])
        self.assertEqual(snap["op"], "snapshot")
        self.assertIsInstance(snap["as_of_ms"], int)
        data = snap["data"]
        self.assertEqual(data["session_id"], fx.SID["a"])
        self.assertFalse(data["is_child"])
        self.assertEqual(data["latest_request"], {
            "id": "live1", "started_at": fx.at("a", 3), "completed_at": fx.at("a", 3) + 5000,
            "status": "completed", "provider_id": fx.PROVIDER, "model_id": fx.FAST,
            "output_tokens": 500, "ttft_ms": 900, "e2e_ms": 5000, "gen_ms": 4100,
            "window_from": "first_token", "eligible": True, "ineligible_reason": None,
            "tps": 122.0, "method": "derived_token_window", "accuracy": "derived",
            "retry_count": 0, "error_type": None})

    def test_session_a_coverage_and_session(self):
        self.use_db("full")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["a"])
        self.assertEqual(snap["coverage"], {
            "eligible": 7, "total": 7, "excluded_by_reason": {},
            "from_ms": fx.at("a") + 11000, "to_ms": fx.at("a", 3) + 5000,
            "partial": False, "truncated": False})
        self.assertEqual(snap["data"]["session"], {"requests": 7, "turns": 4})

    def test_session_a_turn_is_mixed_with_pinned_composition(self):
        self.use_db("full")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["a"])
        turn = snap["data"]["turn"]
        self.assertIsNotNone(turn)
        self.assertEqual({k: turn[k] for k in ("turn_id", "started_at", "completed_at", "wall_ms", "status",
                                               "requests", "retries", "tools", "tool_errors")},
                         {"turn_id": "turn_mixed", "started_at": fx.at("a", 2),
                          "completed_at": fx.at("a", 2) + 15000, "wall_ms": 15000, "status": "completed",
                          "requests": 1, "retries": 0, "tools": 1, "tool_errors": 0})
        self.assertEqual(turn["composition"],
                         {"generation": 5000, "waiting": 0, "tool": 4000, "other": 0, "overlap": 3000,
                          "unknown": 3000})
        self.assertEqual(turn["coverage"], {"eligible": 2, "excluded_by_reason": {}, "partial": False})

    def test_session_a_trend(self):
        self.use_db("full")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["a"])
        trend = snap["data"]["trend"]
        # WDA-412：w3 无首字回退 started 窗后 window_from 标 "start"，单列 start 可比组；
        # 趋势取最新可评请求（live1）所在的 first_token 组，不再含 w3 → 6 条。
        # （快照的 trend 只出基准请求那一组；start 组在 models/history/diagnostics 里各自可见。）
        self.assertEqual(trend["n"], 6)
        self.assertTrue(trend["comparable"])
        self.assertEqual(trend["group"], {"provider_id": fx.PROVIDER, "model_id": fx.FAST,
                                          "window_from": "first_token", "source": "main"})
        self.assertEqual([s["id"] for s in trend["samples"]],
                         ["w1", "w2", "p1", "p2", "m1", "live1"])
        self.assertEqual([s["tps"] for s in trend["samples"]],
                         [100.0, 500.0, 100.0, 100.0, 100.0, 122.0])
        self.assertEqual([s["at"] for s in trend["samples"]],
                         [fx.at("a") + 11000, fx.at("a") + 15000,
                          fx.at("a", 1) + 15000, fx.at("a", 1) + 20000, fx.at("a", 2) + 8000,
                          fx.at("a", 3) + 5000])
        # 总控补充（优先于已读接口冻结）：每个样本带 ttft_ms／gen_ms／output_tokens，
        # 与主值出自同一条请求；末样本（=latest_request live1）逐值钉死。
        for s in trend["samples"]:
            for key in ("id", "at", "tps", "ttft_ms", "gen_ms", "output_tokens"):
                self.assertIn(key, s, (s, key))
        self.assertEqual(trend["samples"][-1], {"id": "live1", "at": fx.at("a", 3) + 5000, "tps": 122.0,
                                                "ttft_ms": 900, "gen_ms": 4100, "output_tokens": 500})
        self.assertEqual([(s["ttft_ms"], s["gen_ms"], s["output_tokens"]) for s in trend["samples"]],
                         [(1000, 10000, 1000), (1000, 2000, 1000),
                          (None, 15000, 1500), (None, 15000, 1500), (None, 8000, 800),
                          (900, 4100, 500)])

    def test_session_a_baseline_and_tools_are_outside_7d_window(self):
        self.use_db("full")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["a"])
        baseline = snap["data"]["baseline"]
        self.assertEqual(baseline["window_days"], 7)
        self.assertFalse(baseline["truncated"])
        self.assertEqual(baseline["n"], 0)
        self.assertEqual(baseline["ttft_ms"], {"p50": None, "p90": None, "n": 0})
        self.assertEqual(baseline["tps"], {"p50": None, "n": 0})
        for cls in ("terminal", "file", "search", "skill", "other"):
            self.assertEqual(snap["data"]["tools"][cls], {"n": 0, "p50_ms": None}, cls)

    def test_session_b_cancelled_latest_and_trend_from_r7(self):
        self.use_db("full")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["b"])
        latest = snap["data"]["latest_request"]
        self.assertEqual({k: latest[k] for k in ("id", "status", "eligible", "ineligible_reason", "tps",
                                                 "method", "accuracy", "ttft_ms", "e2e_ms")},
                         {"id": "r9", "status": "cancelled", "eligible": False,
                          "ineligible_reason": "not_completed", "tps": None, "method": "unavailable",
                          "accuracy": "unavailable", "ttft_ms": 1000,
                          # e2e = completed_at − started_at（冻结 §1.2 定义；夹具行 183000−180000）。
                          # 冻结 §1.3 写的 2000 与自身定义矛盾（那是 gen 窗口 ct−ft 的值），以 §1.2 为准
                          "e2e_ms": 3000})
        self.assertEqual(latest["error_type"], "cancelled")
        trend = snap["data"]["trend"]
        self.assertEqual([s["id"] for s in trend["samples"]], ["r%d" % i for i in range(8)])
        self.assertTrue(all(s["tps"] == 100.0 for s in trend["samples"]))
        self.assertEqual(snap["coverage"]["eligible"], 8)
        self.assertEqual(snap["coverage"]["total"], 10)
        self.assertEqual(snap["coverage"]["excluded_by_reason"], {"no_output": 1, "not_completed": 1})

    def test_turn_compositions_fed_from_fixture_rows(self):
        """turn_parallel／turn_weighted 的 composition：夹具行 → 跨度 → _perf_composition（P2 同款路径）。"""
        db = self.use_db("full")
        con = self.ro_con(db)
        covers = zusage._provider_first_token_cover_rules(con)
        for turn_id, want in (
            ("turn_parallel", six({"generation": 10000, "overlap": 10000})),
            # w3 无首字回退 started 窗（2026-12-18）：生成 Σ=10000+2000+10000
            ("turn_weighted", six({"generation": 22000, "waiting": 2000, "unknown": 6000})),
        ):
            turn = dict(con.execute("select * from turn_usage where session_id=? and turn_id=?",
                                    (fx.SID["a"], turn_id)).fetchone())
            spans = []
            for r in con.execute("select * from model_usage where session_id=? and turn_id=?"
                                 " order by completed_at", (fx.SID["a"], turn_id)):
                row = dict(r)
                st, ft = row["started_at"], row["first_token_at"]
                if ft is not None and st is not None and ft > st:
                    spans.append({"category": "waiting", "start": st, "end": ft})
                gen = zusage._row_gen_ms(row, covers)
                if gen is not None:
                    spans.append({"category": "generation", "start": row["completed_at"] - gen,
                                  "end": row["completed_at"]})
            for r in con.execute("select * from tool_usage where session_id=? and turn_id=?"
                                 " and completed_at is not null", (fx.SID["a"], turn_id)):
                spans.append({"category": "tool", "start": r["started_at"], "end": r["completed_at"]})
            wall = (turn["started_at"], turn["completed_at"])
            self.assertEqual(zusage._perf_composition(spans, wall), want, turn_id)
            self.assertEqual(sum(zusage._perf_composition(spans, wall).values()),
                             turn["completed_at"] - turn["started_at"], turn_id)

    def test_turn_weighted_coverage_pins_partial_rule(self):
        """partial 只在缺端点／负值／反向／越界／墙钟缺失时为真（冻结 §1.3 留给实现钉住的一条）：
        turn_weighted 的两条工具行越出轮墙钟 → outside_wall 排除 + partial=true；仅缺生成窗口不置 partial。"""
        db = self.use_db("full")
        con = self.ro_con(db)
        covers = zusage._provider_first_token_cover_rules(con)

        def block(turn_id):
            turn = dict(con.execute("select * from turn_usage where session_id=? and turn_id=?",
                                    (fx.SID["a"], turn_id)).fetchone())
            reqs = [dict(r) for r in con.execute("select * from model_usage where session_id=? and turn_id=?",
                                                 (fx.SID["a"], turn_id))]
            tools = [dict(r) for r in con.execute("select * from tool_usage where session_id=? and turn_id=?",
                                                  (fx.SID["a"], turn_id))]
            return zusage._perf_turn_block(turn, reqs, tools, covers)

        got = block("turn_weighted")
        self.assertEqual(got["composition"],
                         {"generation": 22000, "waiting": 2000, "tool": 0, "other": 0, "overlap": 0,
                          "unknown": 6000})
        self.assertEqual(got["coverage"],
                         {"eligible": 3,
                          "excluded_by_reason": {"outside_wall": 2},
                          "partial": True})
        mixed = block("turn_mixed")
        self.assertEqual(mixed["coverage"], {"eligible": 2, "excluded_by_reason": {}, "partial": False})

    def test_legacy_variant_null_source_counts_as_main(self):
        self.use_db("legacy_schema")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["hist"])
        latest = snap["data"]["latest_request"]
        self.assertEqual(latest["id"], "h2")
        self.assertEqual(latest["tps"], 500.0)
        self.assertIsNone(latest["error_type"])
        self.assertEqual(snap["data"]["session"], {"requests": 2, "turns": 1})
        self.assertEqual(snap["coverage"]["total"], 2)
        self.assertEqual(snap["coverage"]["eligible"], 2)

    def test_empty_variant_shape(self):
        self.use_db("empty")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["a"])
        self.assertIsNone(snap["data"]["latest_request"])
        self.assertIsNone(snap["data"]["trend"])
        self.assertIsNone(snap["data"]["turn"])
        self.assertEqual(snap["coverage"], {"eligible": 0, "total": 0, "excluded_by_reason": {},
                                            "from_ms": None, "to_ms": None, "partial": False,
                                            "truncated": False})
        self.assertEqual(snap["data"]["session"], {"requests": 0, "turns": 0})
        self.assertEqual(snap["data"]["baseline"]["n"], 0)
        for cls in ("terminal", "file", "search", "skill", "other"):
            self.assertEqual(snap["data"]["tools"][cls]["n"], 0, cls)

    def test_child_session_uses_subagent_sources(self):
        self.use_db("full")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["c1"])
        self.assertTrue(snap["data"]["is_child"])
        self.assertEqual(snap["data"]["latest_request"]["id"], "c1_1")
        self.assertTrue(snap["data"]["latest_request"]["eligible"])
        self.assertEqual(snap["data"]["trend"]["group"]["source"], "sub")
        self.assertIsNone(snap["data"]["turn"])

    def test_unknown_session_returns_empty_shape(self):
        self.use_db("full")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), "sess_does_not_exist")
        self.assertIsNone(snap["data"]["latest_request"])
        self.assertEqual(snap["data"]["session"], {"requests": 0, "turns": 0})
        self.assertEqual(snap["coverage"]["total"], 0)

    def test_corrupt_completed_at_row_is_excluded_not_fatal(self):
        db = self.use_db("full")
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        bad_at = fx.at("a", 3) + 60000
        rw.execute("insert into model_usage (id, logical_request_id, session_id, turn_id, query_source,"
                   " provider_id, model_id, status, started_at, completed_at, output_tokens)"
                   " values ('bad1', 'lr-bad1', ?, 'turn_bad', 'main_turn', ?, ?, 'completed', ?, NULL, 500)",
                   (fx.SID["a"], fx.PROVIDER, fx.FAST, bad_at))
        rw.commit()
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["a"])
        self.assertEqual(snap["coverage"]["total"], 8)
        self.assertEqual(snap["coverage"]["eligible"], 7)
        self.assertEqual(snap["coverage"]["excluded_by_reason"], {"missing_generation_window": 1})
        self.assertTrue(snap["coverage"]["partial"])
        self.assertEqual(snap["data"]["latest_request"]["id"], "live1")
        self.assertEqual(snap["data"]["session"], {"requests": 8, "turns": 4})

    def test_baseline_window_is_seven_days_all_sessions(self):
        db = self.use_db("full")
        now_ms = int(time.time() * 1000)
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        rw.execute("insert into session (id, project_id, slug, directory, title, version, time_created,"
                   " time_updated) values ('sess_recent', 'p', 'sess-recent', '/d', 't', 'v', ?, ?)",
                   (now_ms - 9 * 86400000, now_ms))
        for rid, age_days in (("fresh1", 6), ("stale1", 8)):
            st = now_ms - age_days * 86400000
            rw.execute("insert into model_usage (id, logical_request_id, session_id, turn_id, query_source,"
                       " provider_id, model_id, status, started_at, first_token_at, completed_at,"
                       " time_to_first_token_ms, output_tokens) values (?, 'lr-'||?, 'sess_recent', 'tr',"
                       " 'main_turn', ?, ?, 'completed', ?, ?, ?, ?, 500)",
                       (rid, rid, fx.PROVIDER, fx.FAST, st, st + 200, st + 5200, 200))
        rw.commit()
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), "sess_recent")
        trend = snap["data"]["trend"]
        self.assertEqual([s["id"] for s in trend["samples"]], ["stale1", "fresh1"], "趋势没有时间窗")
        baseline = snap["data"]["baseline"]
        self.assertEqual(baseline["n"], 1, "基线只收近 7 天：8 天前的样本不入")
        self.assertFalse(baseline["truncated"])

    def test_mixed_requests_pool_items_and_baselines(self):
        """V4.1 数据池（mixed 变体手算，§任务简报）：跨模型最近 10 条 mx5…mx14
        （mx0 回退 started 窗后 15 条有效 → truncated=true），每条带 as-of 基线——
        门槛不足全 null；WDA-412 后 mx0 单列 start 组，A 组（首字窗）基线不再含它：
        n＝A 组里完成不晚于自己的条数（mx1–5 为 1–5、mx10–14 为 6–10）；
        mx13 差 1 条不满 10 门槛（此前靠 mx0 凑满 10 才出 110.0），mx14 恰好 10 条
        出 P50（最近秩第 5 位=112.5）。"""
        self.use_db("mixed")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["mix"])
        pool = snap["data"]["requests"]
        base = fx.at("mix")
        self.assertEqual((pool["limit"], pool["n"], pool["truncated"]), (10, 10, True))
        self.assertEqual([it["id"] for it in pool["items"]], ["mx%d" % i for i in range(5, 15)])
        # B 组（mx6–9）不含 mx0，n 不变；A 组各项比「并入 mx0」的旧钉法各少 1
        n_map = {5: 5, 6: 1, 7: 2, 8: 3, 9: 4, 10: 6, 11: 7, 12: 8, 13: 9, 14: 10}
        tps_p50_map = {14: 112.5}   # 最近秩：10 样本取第 5（mx13 只有 9 条，n<10 不出分位）
        ttft_p50_map = {14: 1000}   # ttft 样本＝A 组带首字行：mx13 只有 9 个，不满 10 不出
        want_items = []
        for i in range(5, 15):
            at = base + (i - 1) * 60000 + 5000
            n = n_map[i]
            full = n >= 10
            want_items.append({
                "id": "mx%d" % i, "at": at,
                "turn_id": "turn_mx2" if i <= 7 else "turn_mx3" if i <= 11 else "turn_mx4",
                "provider_id": fx.MIX_PROVIDER,
                "model_id": fx.MIX_A if (i <= 5 or i >= 10) else fx.MIX_B,
                "window_from": "first_token", "tps": 100.0 + 2.5 * i,
                "ttft_ms": None if i == 8 else 1000, "gen_ms": 4000,
                "output_tokens": 400 + 10 * i, "e2e_ms": 5000, "first_token_at": at - 4000,
                "baseline": {"n": n, "tps_p50": tps_p50_map.get(i) if full else None,
                             "ttft_p50": ttft_p50_map.get(i) if full else None, "ttft_p90": None}})
        self.assertEqual(pool["items"], want_items)

    def test_mixed_turns_pool_matches_turn_blocks(self):
        """V4.4 轮次池：最近完成轮直取（不再由请求池反推），旧 → 新；wall_ms／composition
        是整轮的而不是单条请求的。mixed 夹具的 4 个完成轮全进池（≤10）。"""
        self.use_db("mixed")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["mix"])
        turns = snap["data"]["turns"]
        self.assertEqual([t["turn_id"] for t in turns], ["turn_mx1", "turn_mx2", "turn_mx3", "turn_mx4"])
        mx2 = turns[1]
        self.assertEqual({k: mx2[k] for k in ("started_at", "completed_at", "wall_ms", "status",
                                              "requests", "retries", "tools", "tool_errors")},
                         {"started_at": fx.at("mix") + 240000, "completed_at": fx.at("mix") + 365000,
                          "wall_ms": 125000, "status": "completed", "requests": 3, "retries": 0,
                          "tools": 0, "tool_errors": 0})
        self.assertEqual(mx2["composition"], {"generation": 12000, "waiting": 3000, "tool": 0,
                                              "other": 0, "overlap": 0, "unknown": 110000})
        self.assertEqual(mx2["coverage"], {"eligible": 3, "excluded_by_reason": {}, "partial": False})
        self.assertEqual(snap["data"]["turn"]["turn_id"], "turn_mx4")
        self.assertEqual(snap["data"]["turn"], turns[-1], "顶层 turn＝最新完成轮，与池尾同块")

    def test_mixed_baseline_is_asof_no_future_samples(self):
        """as-of 语义的直接断言：mx10 的基线不含 mx11–14（A 组 n=6＝mx1–5＋mx10，而非 10；
        WDA-412 后 mx0 单列 start 组，不再算进 A 首字窗基线）；mx5 的基线不含 mx6 之后才
        完成的任何 A 样本（n=5＝mx1–5）。"""
        self.use_db("mixed")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["mix"])
        items = {it["id"]: it for it in snap["data"]["requests"]["items"]}
        self.assertEqual(items["mx10"]["baseline"],
                         {"n": 6, "tps_p50": None, "ttft_p50": None, "ttft_p90": None})
        self.assertEqual(items["mx5"]["baseline"],
                         {"n": 5, "tps_p50": None, "ttft_p50": None, "ttft_p90": None})

    def test_asof_baseline_window_bounds_are_exactly_seven_days(self):
        """as-of 回看窗口的两个边界：恰好 7 天前的样本算、7 天零 1 毫秒前的不算；上界含该
        请求自己、之后 1 毫秒完成的不算（顺序打乱给，验证不依赖输入顺序）。窗口内正好 10 个：
        tps = 100（7 天前）、101…108（1–8 分钟前）、108（自己）→ 最近秩 P50 = 第 5 个 = 104；
        首字 = 900、1001…1008、1008 → 第 5 个 = 1004；首字不足 50 个，P90 为 null。"""
        at, day, minute = 1800000000000, zusage._PERF_DAY_MS, 60000
        samples = [(at + 1, 999.0, 9999), (at - 7 * day - 1, 999.0, 9999), (at - 8 * day, 999.0, 9999),
                   (at - 7 * day, 100.0, 900), (at, 108.0, 1008)]
        samples += [(at - i * minute, 100.0 + i, 1000 + i) for i in range(1, 9)]
        self.assertEqual(zusage._perf_asof_baseline(at, samples),
                         {"n": 10, "tps_p50": 104.0, "ttft_p50": 1004, "ttft_p90": None})

    def test_pool_queries_are_bounded_and_deduped(self):
        """查询有界：10 条请求分属 3 轮，「该轮的请求行」只查 3 次（顶层 turn_mx4 一次 + 池里
        另两轮各一次，同轮不重复）；基线查询是顶层 1 次 + 两个可比组各 1 次，且每组只查
        「该组最早一条 − 7 天 ～ 该组最晚一条（含）」这一段（更早的行不可能进任何一条的窗口）。"""
        self.use_db("mixed")
        reads, real_open, orig = [], zusage._perf_open, zusage._perf_open

        class Counting(object):
            def __init__(self, inner):
                self._inner = inner

            def read(self, sql, params=(), **kw):
                reads.append((" ".join(sql.split()), tuple(params)))
                return self._inner.read(sql, params, **kw)

            def __getattr__(self, name):
                return getattr(self._inner, name)

        zusage._perf_open = lambda context: Counting(real_open(context))
        try:
            snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["mix"])
        finally:
            zusage._perf_open = orig
        self.assertEqual(sum(1 for s, _ in reads if "and turn_id = ?" in s and "from model_usage" in s), 1,
                         "WP03 N+1 批量化：轮池明细收敛为一次批量 IN 查询")
        self.assertEqual(sum(1 for s, _ in reads if "turn_id in (" in s and "from model_usage" in s), 1,
                         "批量 IN 查询在场")
        bases = [(s, p) for s, p in reads if "m.provider_id = ?" in s]
        self.assertEqual(len(bases), 3, "基线：顶层 1 次 + 两个可比组各 1 次")
        self.assertEqual(sorted(len(p) for _, p in bases), [5, 5, 5], "每次基线查询的行数上限参数随语句一起绑定")
        day, groups = zusage._PERF_DAY_MS, {}
        for it in snap["data"]["requests"]["items"]:
            lo, hi = groups.setdefault((it["provider_id"], it["model_id"]), [it["at"], it["at"]])
            groups[(it["provider_id"], it["model_id"])] = [min(lo, it["at"]), max(hi, it["at"])]
        want = {(lo - 7 * day, hi, key[0], key[1]) for key, (lo, hi) in groups.items()}
        got = [(p[0], p[1], p[2], p[3]) for _, p in bases]
        self.assertEqual(want - set(got), set(), "每个可比组的查询范围＝最早一条 − 7 天 ～ 最晚一条（含）")
        self.assertEqual(len(got), len(set(got)), "顶层那次（算到「现在」）的范围与逐组的不同，不重复")

    def test_mixed_ab_switch_keeps_both_segments_and_separate_baselines(self):
        """A → B → A：窗口里 A 的两段都在（不被切换清空），两组基线分开算——mx14 的
        A 组基线 n=10（mx1–5＋mx10–14；WDA-412 后 mx0 单列 start 组，不再并入 A 首字窗
        基线）只数 A，不含 B 的 mx6–9；mx9 的 B 组 n=4 只数 B。"""
        self.use_db("mixed")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["mix"])
        items = snap["data"]["requests"]["items"]
        self.assertEqual([it["model_id"] for it in items],
                         [fx.MIX_A] + [fx.MIX_B] * 4 + [fx.MIX_A] * 5)
        by_id = {it["id"]: it for it in items}
        # n=10：最近秩 P50＝第 ceil(10·0.5)=5 个＝112.5（10 样本：102.5…135）
        self.assertEqual(by_id["mx14"]["baseline"], {"n": 10, "tps_p50": 112.5, "ttft_p50": 1000,
                                                     "ttft_p90": None})
        self.assertEqual(by_id["mx9"]["baseline"],
                         {"n": 4, "tps_p50": None, "ttft_p50": None, "ttft_p90": None})

    def test_mixed_missing_ttft_keeps_tps(self):
        """mx8 缺 TTFT 上报：ttft_ms 显式 null、tps 仍在（first_token_at 照常有值，
        仍 eligible），它的基线 n=3（mx6–8）。"""
        self.use_db("mixed")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["mix"])
        by_id = {it["id"]: it for it in snap["data"]["requests"]["items"]}
        it = by_id["mx8"]
        self.assertEqual((it["ttft_ms"], it["tps"], it["first_token_at"], it["gen_ms"]),
                         (None, 120.0, fx.at("mix") + 7 * 60000 + 1000, 4000))
        self.assertEqual(it["baseline"]["n"], 3)

    def test_mixed_invalid_request_never_enters_pool_or_turns(self):
        """无首字的 mx0（回退窗口后可评，15 条有效里最旧）：不进 items 只因窗口名额；V4.4 轮池按完成轮直取，
        turn_mx1 作为完成轮照常在池（该轮的代表性由其它请求提供），其 weighted_tps 只计有效样本。"""
        self.use_db("mixed")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["mix"])
        pool = snap["data"]["requests"]
        self.assertNotIn("mx0", [it["id"] for it in pool["items"]])
        self.assertEqual(pool["n"], 10, "无效行不占窗口")
        mx1 = [t for t in snap["data"]["turns"] if t["turn_id"] == "turn_mx1"][0]
        self.assertIn("turn_mx1", [t["turn_id"] for t in snap["data"]["turns"]])
        self.assertIsNotNone(mx1["weighted_tps"], "该轮其它请求有有效样本：轮照常有加权速度")
        self.assertGreaterEqual(mx1["requests"], 4, "mx0 只是该轮之一（无效行不占窗口名额，轮整体照常）")

    def test_single_eligible_request_session_pool(self):
        """只有 1 条有效请求的会话：n=1、items 恰好一条、truncated=False；轮行缺席的
        turn_id 不进 turns。"""
        db = self.use_db("full")
        now = fx.at("a", 4)   # hour 4 空闲，不与任何既有数据重叠
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        rw.execute("insert into session (id, project_id, slug, directory, title, version,"
                   " time_created, time_updated) values ('sess_solo', 'p', 'sess-solo', '/d',"
                   " 't', 'v', ?, ?)", (now - 1000, now))
        rw.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                   " query_source, provider_id, model_id, status, started_at, first_token_at,"
                   " completed_at, time_to_first_token_ms, output_tokens) values"
                   " ('solo1', 'lr-solo1', 'sess_solo', 'turn_solo', 'main_turn', ?,"
                   " 'Model-Solo', 'completed', ?, ?, ?, ?, 400)",
                   (fx.PROVIDER, now, now + 800, now + 4800, 800))
        rw.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                   " query_source, provider_id, model_id, status, started_at, completed_at,"
                   " output_tokens) values ('solo0', 'lr-solo0', 'sess_solo', 'turn_solo',"
                   " 'main_turn', ?, 'Model-Solo', 'completed', ?, ?, 100)",
                   (fx.PROVIDER, now + 15000, now + 15000))   # 零窗行（started==completed，无生成窗口）
        rw.commit()
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), "sess_solo")
        pool = snap["data"]["requests"]
        self.assertEqual(pool["limit"], 10)
        self.assertEqual(pool["n"], 1)
        self.assertFalse(pool["truncated"])
        self.assertEqual(pool["items"], [{
            "id": "solo1", "at": now + 4800, "turn_id": "turn_solo", "provider_id": fx.PROVIDER,
            "model_id": "Model-Solo", "window_from": "first_token", "tps": 100.0,
            "ttft_ms": 800, "gen_ms": 4000, "output_tokens": 400, "e2e_ms": 4800,
            "first_token_at": now + 800,
            "baseline": {"n": 1, "tps_p50": None, "ttft_p50": None, "ttft_p90": None}}])
        self.assertEqual(snap["data"]["turns"], [], "turn_solo 没有轮行，不出现")

    def test_no_eligible_requests_empty_pool(self):
        """没有有效请求：items=[]、n=0、turns=[]（aux 有行但全缺窗口；未知会话同理）。"""
        self.use_db("full")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["aux"])
        self.assertEqual(snap["data"]["requests"],
                         {"limit": 10, "n": 0, "truncated": False, "items": []})
        self.assertEqual(snap["data"]["turns"], [])
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), "sess_does_not_exist")
        self.assertEqual(snap["data"]["requests"]["items"], [])
        self.assertEqual(snap["data"]["turns"], [])

    def test_legacy_variant_pool_without_turn_blocks(self):
        """legacy_schema：requests 照常出（NULL 来源的 h1 也算主请求），turns=[]
        （turn_h 没有轮行）。as-of 基线跨全部本地会话：h1 的组含 a/b 会话的同组样本
        （都完成于 h1 之前），但绝不含比自己晚完成的 h2（h2 要到 h1 的基线才有）。
        WDA-412：无首字的 w3 回退 started 窗、window_from 标 start，不再并入
        first_token 组——h1 的基线少 1（16→15）。"""
        self.use_db("legacy_schema")
        snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["hist"])
        pool = snap["data"]["requests"]
        self.assertEqual((pool["n"], pool["truncated"]), (2, False))
        self.assertEqual([it["id"] for it in pool["items"]], ["h1", "h2"])
        self.assertEqual([it["tps"] for it in pool["items"]], [100.0, 500.0])
        # h1 的 first_token 组 as-of 样本：a 会话 w1/w2/p1/p2/m1/live1（6）＋b 会话 r0–r7（8）
        # ＋h1 自己 = 15；tps 13×100＋122.0＋500 → 最近秩 P50=100.0，ttft 样本不含 w3 不变
        self.assertEqual(pool["items"][0]["baseline"], {"n": 15, "tps_p50": 100.0,
                                                        "ttft_p50": 1000, "ttft_p90": None})
        # h2 的基线再加 h1 = 16
        self.assertEqual(pool["items"][1]["baseline"], {"n": 16, "tps_p50": 100.0,
                                                        "ttft_p50": 1000, "ttft_p90": None})
        self.assertEqual(snap["data"]["turns"], [])


class PerfCapsTests(EnvCase):
    """caps：features 全部按实际探测的表与列（加行）算出。"""

    FULL_FEATURES = {
        "request_window": "supported", "request_tps": "supported", "ttft": "partial",
        "tool_intervals": "supported", "agent_tree": "supported", "dependencies": "supported",
        "retry_events": "partial", "error_class": "supported", "context": "supported",
        "approval_history": "unsupported", "route_identity": "unsupported", "goal_state": "supported",
        "running_turn_rows": "unsupported", "running_tool_rows": "supported"}

    def test_full_features_table_and_shape(self):
        self.use_db("full")
        caps = self.caps()
        self.assertEqual(caps["v"], 1)
        self.assertTrue(caps["ok"])
        self.assertEqual(caps["op"], "caps")
        self.assertEqual(caps["host"], "zcode")
        self.assertIsInstance(caps["source_key"], str)
        self.assertTrue(caps["source_key"].startswith("perf-"))
        self.assertEqual(caps["capability"]["data_read"], "supported")
        self.assertEqual(caps["capability"]["features"], self.FULL_FEATURES)
        # P2 起如实广告查询族（P1 冻结时的两 op 是当时的全部）；部署验证抓到 models/trace 可用而 caps 只报旧两 op
        self.assertEqual(caps["ops"], ["caps", "snapshot", "recent", "requests", "history", "trace", "models", "overview", "diagnostics"])

    def test_empty_variant_dependencies_unsupported(self):
        self.use_db("empty")
        features = self.caps()["capability"]["features"]
        self.assertEqual(features["dependencies"], "unsupported", "链接表都在但没有行")
        self.assertEqual(features["running_tool_rows"], "unsupported", "没有运行中的工具行")

    def test_legacy_variant_features(self):
        self.use_db("legacy_schema")
        features = self.caps()["capability"]["features"]
        for key, want in (("error_class", "unsupported"), ("retry_events", "partial"),
                          ("goal_state", "unsupported"), ("dependencies", "unsupported"),
                          ("running_turn_rows", "unsupported"),
                          # 冻结 §1.1 规则「缺 tool_usage.completed_at → partial」：legacy 变体
                          # 摘的是 first_output_at/time_to_first_output_ms，completed_at 仍在 → supported
                          ("tool_intervals", "supported"),
                          ("ttft", "partial"), ("agent_tree", "supported"),
                          ("request_window", "supported")):
            self.assertEqual(features[key], want, key)

    def test_workbuddy_caps_passthrough_and_snapshot_unsupported(self):
        wb_db = self.dir / "wb" / "wb.db"
        wb_db.parent.mkdir(parents=True)
        con = sqlite3.connect(str(wb_db))
        con.execute("create table session_usage (session_id text, used integer, size integer, updated_at integer)")
        con.execute("insert into session_usage values ('s1', 1, 2, 3)")
        con.commit()
        con.close()
        os.environ["ZUSAGE_WORKBUDDY_DB"] = str(wb_db)
        context = zusage.default_context("workbuddy")
        caps = zusage._perf_caps(context)
        self.assertEqual(caps["capability"]["data_read"],
                         zusage.adapter_capabilities("workbuddy")["data_read"])
        self.assertEqual(caps["ops"], ["caps"])
        with self.assertRaises(zusage.PerfFailure) as caught:
            zusage._perf_snapshot(context, "s1")
        self.assertEqual(caught.exception.code, "UNSUPPORTED")


class PerfCliContractTests(EnvCase):
    """真实子进程：单行 JSON、退出码、错误契约、与旧出口交叉对账。"""

    def perf(self, db, *args):
        payload = [arg if arg.startswith("{") else arg for arg in args]
        return self.run_cli(db, "perf", *payload)

    def test_snapshot_cross_checks_with_legacy_json_exit(self):
        db = fx.build(self.dir / "full", "full")
        out = self.perf(db, "snapshot", json.dumps({"session_id": fx.SID["a"]}))
        self.assertEqual(out.returncode, 0, out.stderr or out.stdout)
        self.assertNotIn("\n", out.stdout.strip())
        snap = json.loads(out.stdout)
        self.assertLessEqual(len(out.stdout.encode("utf-8")), 32768, "整份 snapshot ≤32KiB")
        legacy = self.run_cli(db, "json", fx.SID["a"])
        self.assertEqual(legacy.returncode, 0, legacy.stderr)
        frame = json.loads(legacy.stdout)
        row = next(r for r in frame["recent"] if r["sid"] == fx.SID["a"])
        self.assertEqual(snap["data"]["latest_request"]["tps"], row["last"]["tps"])
        self.assertEqual(snap["data"]["latest_request"]["tps"], 122.0)

    def test_mixed_snapshot_output_within_32kib(self):
        """V4.1 加了 requests／turns 两块后整份 snapshot 仍 ≤32KiB（mixed 变体、满窗口）。"""
        db = fx.build(self.dir / "mixed", "mixed")
        out = self.perf(db, "snapshot", json.dumps({"session_id": fx.SID["mix"]}))
        self.assertEqual(out.returncode, 0, out.stderr or out.stdout)
        self.assertNotIn("\n", out.stdout.strip())
        self.assertLessEqual(len(out.stdout.encode("utf-8")), 32768, "整份 snapshot ≤32KiB")
        snap = json.loads(out.stdout)
        self.assertEqual(snap["data"]["requests"]["n"], 10)
        self.assertEqual(len(snap["data"]["turns"]), 4, "V4.4 轮池：mixed 的 4 个完成轮全进池")

    def test_legacy_variant_h2_is_latest_in_real_cli(self):
        db = fx.build(self.dir / "legacy", "legacy_schema")
        out = self.perf(db, "snapshot", json.dumps({"session_id": fx.SID["hist"]}))
        self.assertEqual(out.returncode, 0, out.stderr or out.stdout)
        snap = json.loads(out.stdout)
        self.assertEqual(snap["data"]["latest_request"]["id"], "h2")
        self.assertEqual(snap["data"]["latest_request"]["tps"], 500.0)
        self.assertEqual(snap["data"]["session"]["requests"], 2, "NULL 来源的 h1 也计为主请求")

    def test_host_prefix_form_and_first_arg_form(self):
        db = fx.build(self.dir / "full", "full")
        out = self.run_cli(db, "--host", "zcode", "perf", "caps")
        self.assertEqual(out.returncode, 0, out.stderr or out.stdout)
        self.assertEqual(json.loads(out.stdout)["op"], "caps")
        out = self.run_cli(db, "perf", "caps")
        self.assertEqual(out.returncode, 0, out.stderr or out.stdout)
        self.assertEqual(json.loads(out.stdout)["host"], "zcode")

    def test_invalid_requests(self):
        db = fx.build(self.dir / "full", "full")
        ok_sid = json.dumps({"session_id": fx.SID["a"]})
        cases = [
            ("bad json", ["snapshot", "{not-json"]),
            ("non object", ["snapshot", "[1,2]"]),
            ("non object string", ["snapshot", '"sess_main_a"']),
            ("unknown op", ["bogus", ok_sid]),
            ("missing op", []),
            ("unknown top key", ["snapshot", json.dumps({"session_id": fx.SID["a"], "extra": 1})]),
            ("session_id empty", ["snapshot", json.dumps({"session_id": ""})]),
            ("session_id colon", ["snapshot", json.dumps({"session_id": "sess_a:b"})]),
            ("session_id quote", ["snapshot", json.dumps({"session_id": 'sess_a"b'})]),
            ("session_id space", ["snapshot", json.dumps({"session_id": "sess_a b"})]),
            ("session_id too long", ["snapshot", json.dumps({"session_id": "sess_" + "a" * 121})]),
            ("session_id missing", ["snapshot", "{}"]),
            ("session_id not string", ["snapshot", json.dumps({"session_id": 17})]),
            ("caps unknown key", ["caps", json.dumps({"nope": 1})]),
            ("extra positional", ["caps", "{}", "{}"]),
        ]
        for name, args in cases:
            with self.subTest(case=name):
                out = self.perf(db, *args)
                self.assertEqual(out.returncode, 2, (name, out.stdout, out.stderr))
                self.assertNotIn("\n", out.stdout.strip(), name)
                envelope = json.loads(out.stdout)
                self.assertEqual(envelope["v"], 1, name)
                self.assertFalse(envelope["ok"], name)
                self.assertIn("error", envelope, name)
                message = envelope["error"]["message"]
                self.assertEqual(envelope["error"]["code"], "INVALID_REQUEST", name)
                self.assertLessEqual(len(message), 200, name)
                self.assertNotIn(str(self.dir), message, name)
                self.assertNotIn(str(self.home), message, name)

    def test_missing_timing_column_or_table_fails_closed_not_a_crash(self):
        """旧宿主 schema 缺请求计时列：caps 如实报 request_window 与 request_tps unsupported，
        snapshot 回 UNSUPPORTED 信封退出 2——不许裸穿 traceback（R1 审查 MAJOR：动态选列后
        缺键的行进到 _row_gen_ms 的下标访问）。整张 model_usage 表都缺时严格 reader 的探测
        就过不去，两个 op 都是 SOURCE_UNAVAILABLE 信封，同样不裸穿。"""
        sid = json.dumps({"session_id": fx.SID["a"]})

        def rebuild_without(gone):
            db = fx.build(self.dir / ("nowin-%s" % (gone or "table")), "full")
            con = sqlite3.connect(str(db))
            if gone is None:
                con.execute("drop table model_usage")
            else:   # 重建一张少一列的表（不依赖 SQLite 3.35 才有的 DROP COLUMN）
                keep = [r[1] for r in con.execute("PRAGMA table_info(model_usage)") if r[1] != gone]
                con.execute("create table model_usage_new as select %s from model_usage" % ", ".join(keep))
                con.execute("drop table model_usage")
                con.execute("alter table model_usage_new rename to model_usage")
            con.commit()
            con.close()
            return db

        # 计时三列与窗口选择两列（复审 MAJOR-2：缺 model_id／reasoning_tokens 时
        # _uses_started_window 的下标访问同样裸穿）：caps 也如实报 unsupported
        for gone in ("first_token_at", "started_at", "completed_at", "model_id", "reasoning_tokens"):
            with self.subTest(missing=gone):
                db = rebuild_without(gone)
                caps = self.perf(db, "caps")
                self.assertEqual(caps.returncode, 0, caps.stderr)
                features = json.loads(caps.stdout)["capability"]["features"]
                self.assertEqual(features["request_window"], "unsupported")
                self.assertEqual(features["request_tps"], "unsupported")
                out = self.perf(db, "snapshot", sid)
                self.assertEqual(out.returncode, 2, (out.stdout, out.stderr))
                envelope = json.loads(out.stdout)
                self.assertEqual((envelope["v"], envelope["ok"], envelope["op"]), (1, False, "snapshot"))
                self.assertEqual(envelope["error"]["code"], "UNSUPPORTED")
                self.assertLessEqual(len(envelope["error"]["message"]), 200)
                self.assertNotIn(str(self.dir), envelope["error"]["message"], "信封不带绝对路径")
                self.assertEqual(out.stderr, "", "不许裸穿 traceback")
        # 缺 id：TPS 本身算得出（caps 照常报 supported），但 snapshot 的最近请求与趋势样本都要回显 id
        db = rebuild_without("id")
        caps = self.perf(db, "caps")
        features = json.loads(caps.stdout)["capability"]["features"]
        self.assertEqual((features["request_window"], features["request_tps"]), ("supported", "supported"))
        out = self.perf(db, "snapshot", sid)
        self.assertEqual(out.returncode, 2, (out.stdout, out.stderr))
        self.assertEqual(json.loads(out.stdout)["error"]["code"], "UNSUPPORTED")
        self.assertEqual(out.stderr, "", "不许裸穿 traceback")
        db = rebuild_without(None)
        for args in (("caps",), ("snapshot", sid)):
            with self.subTest(missing="table", op=args[0]):
                out = self.perf(db, *args)
                self.assertEqual(out.returncode, 2, (out.stdout, out.stderr))
                envelope = json.loads(out.stdout)
                self.assertEqual((envelope["v"], envelope["ok"]), (1, False))
                self.assertEqual(envelope["error"]["code"], "SOURCE_UNAVAILABLE")
                self.assertEqual(out.stderr, "", "不许裸穿 traceback")

    def test_missing_db_is_not_installed_and_creates_nothing(self):
        target = self.dir / "absent" / "db.sqlite"
        target.parent.mkdir(parents=True)
        out = self.perf(target, "caps")
        self.assertEqual(out.returncode, 2)
        envelope = json.loads(out.stdout)
        self.assertEqual(envelope["error"]["code"], "NOT_INSTALLED")
        self.assertEqual(os.listdir(target.parent), [], "严格只读路径绝不建库")

    def test_corrupt_db_is_source_unavailable(self):
        db = fx.build(self.dir / "corrupt", "corrupt")
        out = self.perf(db, "caps")
        self.assertEqual(out.returncode, 2)
        envelope = json.loads(out.stdout)
        self.assertEqual(envelope["error"]["code"], "SOURCE_UNAVAILABLE")
        self.assertNotIn(str(db), envelope["error"]["message"], "错误信息只报文件名不报路径")

    def test_unknown_host_fails_closed(self):
        db = fx.build(self.dir / "full", "full")
        out = self.perf(db, "caps", "--host", "bogus")
        self.assertEqual(out.returncode, 2)
        self.assertEqual(json.loads(out.stdout)["error"]["code"], "UNSUPPORTED_HOST")

    def test_workbuddy_snapshot_unsupported_in_cli(self):
        wb_db = self.dir / "wb" / "wb.db"
        wb_db.parent.mkdir(parents=True)
        con = sqlite3.connect(str(wb_db))
        con.execute("create table session_usage (session_id text, used integer, size integer, updated_at integer)")
        con.commit()
        con.close()
        env_db = os.environ.get("ZCODE_SESSION_DB_PATH")
        os.environ["ZUSAGE_WORKBUDDY_DB"] = str(wb_db)
        try:
            # 显式 --host workbuddy：无 host 提示时 auto 探测会按 env 库的存在性判定宿主
            out = self.run_cli(wb_db, "perf", "snapshot", json.dumps({"session_id": "sess_s1"}),
                               "--host", "workbuddy")
        finally:
            if env_db is None:
                os.environ.pop("ZUSAGE_WORKBUDDY_DB", None)
            else:
                os.environ["ZUSAGE_WORKBUDDY_DB"] = env_db
        self.assertEqual(out.returncode, 2, out.stdout)
        self.assertEqual(json.loads(out.stdout)["error"]["code"], "UNSUPPORTED")


class PerfOverviewTests(EnvCase):
    """V4.4.1 overview：HUD 时间轴专用投影——作用域解析/降级、hour/day 粒度、
    只到当前小时、桶形状与 snapshot.buckets 同形、截断披露。"""

    def _cli(self, db, body):
        out = self.run_cli(db, "perf", "overview", json.dumps(body))
        self.assertEqual(out.returncode, 0, out.stderr[-300:] or out.stdout[-300:])
        return json.loads(out.stdout)

    def test_overview_session_day_slots_and_shape(self):
        db = self.use_db("full")
        now = int(time.time() * 1000)
        day0 = (now + 480 * 60000) // 86400000 * 86400000 - 480 * 60000   # 本地今天 00:00
        st = day0 - 3600 * 1000   # 去时爆：行锚昨天 23:00（永远完整过去，不依赖真实钟点）
        con = sqlite3.connect(str(db))
        con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                    " query_source, provider_id, model_id, status, started_at, first_token_at,"
                    " completed_at, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?)",
                    ("ov1", "lr-ov1", fx.SID["a"], "tov1", "main_turn",
                     fx.PROVIDER, fx.FAST, "completed", st, st + 500, st + 5000, 1000))
        con.commit()
        con.close()
        env = self._cli(db, {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                             "granularity": "day", "days": 7, "tz_offset_min": 480,
                             "query_id": "hud-7d"})
        self.assertEqual(env["data"]["bucket"], "day")
        self.assertEqual(env["data"]["scope_effective"], "session")
        self.assertLessEqual(len(env["data"]["buckets"]), 7)
        self.assertGreater(len(env["data"]["buckets"]), 0)
        rowday = [b for b in env["data"]["buckets"] if b["from_ms"] == ((st + 480 * 60000) // 86400000) * 86400000 - 480 * 60000][0]
        self.assertEqual(rowday["requests"], 1, "行所在日桶收 1 条")
        self.assertEqual(rowday["eligible"], 1)
        self.assertIsNotNone(rowday["weighted_tps"])
        self.assertFalse(rowday["ongoing"], "完整过去日不标 ongoing")
        today = env["data"]["buckets"][-1]
        self.assertTrue(today["ongoing"], "今天桶＝当前日（未结束）")
        # 桶形状与 snapshot.buckets 同形（渲染端一套消费代码）
        for key in ("from_ms", "until_ms", "requests", "eligible", "output_tokens",
                    "gen_ms", "weighted_tps", "ongoing"):
            self.assertIn(key, today)

    def test_overview_hour_only_past_slots(self):
        """hour 粒度＝本地今天 00:00 起逐小时，只到当前小时（R10：未来空桶不画）。"""
        db = self.use_db("full")
        now = int(time.time() * 1000)
        con = sqlite3.connect(str(db))
        st = now - 30 * 60 * 1000   # 本小时内
        con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                    " query_source, provider_id, model_id, status, started_at, first_token_at,"
                    " completed_at, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?)",
                    ("ov2", "lr-ov2", fx.SID["a"], "tov2", "main_turn",
                     fx.PROVIDER, fx.FAST, "completed", st, st + 500, st + 5000, 500))
        con.commit()
        con.close()
        tz_ms = 480 * 60000
        env = self._cli(db, {"scope": {"kind": "session", "session_id": fx.SID["a"]},
                             "granularity": "hour", "tz_offset_min": 480})
        self.assertEqual(env["data"]["bucket"], "hour")
        slots = env["data"]["buckets"]
        self.assertLessEqual(len(slots), 24)
        first_local = slots[0]["from_ms"] + tz_ms
        self.assertEqual(first_local % 86400000, 0, "首槽＝本地今天 00:00（不是只有当前小时）")
        for a, b in zip(slots, slots[1:]):
            self.assertEqual(b["from_ms"] - a["from_ms"], 3600000, "小时槽连续")
        self.assertEqual(len(slots), (slots[-1]["from_ms"] + tz_ms - first_local) // 3600000 + 1,
                         "槽数＝今天已过小时数＋1")
        self.assertTrue(slots[-1]["ongoing"], "最后一槽＝当前小时（未结束）")
        for b in slots[:-1]:
            self.assertFalse(b["ongoing"], "历史小时槽不标 ongoing")
        self.assertFalse(any(b["from_ms"] > now for b in slots), "没有未来槽")

    def test_overview_project_resolves_and_degrades(self):
        db = self.use_db("full")
        env = self._cli(db, {"scope": {"kind": "project", "session_id": fx.SID["a"]},
                             "granularity": "day", "days": 7})
        self.assertEqual(env["data"]["scope_effective"], "project", "session 行有 project_id：解析成功")
        # 降级：session 行 project_id 为空串（NOT NULL 列的最接近「无项目」形态）→ scope_effective=session
        con = sqlite3.connect(str(db))
        con.execute("update session set project_id = '' where id = ?", (fx.SID["a"],))
        con.commit()
        con.close()
        env2 = self._cli(db, {"scope": {"kind": "project", "session_id": fx.SID["a"]},
                              "granularity": "day", "days": 7})
        self.assertEqual(env2["data"]["scope_effective"], "session", "pid 缺失：显式降级 session（§11.2）")

    def test_overview_all_scope_and_validation(self):
        db = self.use_db("full")
        env = self._cli(db, {"scope": {"kind": "all"}, "granularity": "day", "days": 30})
        self.assertEqual(env["data"]["bucket"], "day")
        self.assertLessEqual(len(env["data"]["buckets"]), 30)
        out = self.run_cli(db, "perf", "overview", json.dumps(
            {"scope": {"kind": "session", "session_id": fx.SID["a"]}, "granularity": "week"}))
        self.assertEqual(out.returncode, 2, "granularity 枚举外拒")
        out = self.run_cli(db, "perf", "overview", json.dumps(
            {"scope": {"kind": "session", "session_id": fx.SID["a"]}, "days": 0}))
        self.assertEqual(out.returncode, 0, "days 越界按惯例钳制不报错（§1 limit/tz 同款）")
        self.assertLessEqual(len(json.loads(out.stdout)["data"]["buckets"]), 30, "钳后 days=1：单槽")


class PerfStrictReadOnlyTests(EnvCase):
    """perf 只走 strict ro 链：缺库不建文件、坏库明确降级、绝不回落 legacy _open_ro。"""

    def test_perf_does_not_use_legacy_open_ro(self):
        db = self.use_db("full")
        saved = zusage._open_ro

        def _boom(*args, **kwargs):
            raise AssertionError("perf 不得走带回退的 legacy _open_ro")

        zusage._open_ro = _boom
        try:
            caps = self.caps()
            snap = zusage._perf_snapshot(zusage.default_context("zcode"), fx.SID["a"])
        finally:
            zusage._open_ro = saved
        self.assertTrue(caps["ok"])
        self.assertEqual(snap["data"]["latest_request"]["tps"], 122.0)
        self.assertIsInstance(db.read_bytes()[:4], bytes)

    def test_missing_db_caps_not_installed_in_process(self):
        self.use_db("missing")
        with self.assertRaises(FileNotFoundError):
            self.caps()


class PerfPrivacyTests(EnvCase):
    """不读敏感列：哨兵串与工具名一律不进 perf 输出。"""

    def test_canary_strings_and_tool_names_never_leak(self):
        db = fx.build(self.dir / "full", "full")
        rw = sqlite3.connect(str(db))
        self.addCleanup(rw.close)
        rw.execute("update model_usage set error_message='CANARY-err', raw_usage_json='CANARY-raw',"
                   " provider_metadata_json='CANARY-meta'")
        rw.execute("update session set title='CANARY-title', directory='CANARY-dir', path='CANARY-path'")
        rw.commit()
        outs = [
            self.run_cli(db, "perf", "snapshot", json.dumps({"session_id": fx.SID["a"]})),
            self.run_cli(db, "perf", "caps"),
        ]
        for out in outs:
            self.assertEqual(out.returncode, 0, out.stderr or out.stdout)
            for needle in ("CANARY", "Bash", "AskUserQuestion", "Read"):
                self.assertNotIn(needle, out.stdout, needle)


class PerfOverviewCoverageTests(EnvCase):
    """F01（§5）：overview 扫描触顶时逐桶覆盖状态——切点之前的桶是「未读取」，
    不是零请求；部分桶不得冒充完整桶。桶级 cov 由内核输出，渲染端只消费不推断。"""

    TZ = 480
    TZ_MS = 480 * 60000

    def run_cli(self, db, *args, **kw):
        # 截断机制的夹具按 20000 的旧行数手算；生产默认已提到 12 万（覆盖 30 天），
        # 这里用 env 把上限钉回 20000——机制测试钉口径，不依赖生产数值。
        # 拷贝后再改：不得原地变异调用方传入的 extra_env（审查 MINOR）。
        extra = dict(kw.pop("extra_env", None) or {})
        extra["ZUSAGE_PERF_HIST_SCAN_MAX"] = "20000"
        kw["extra_env"] = extra
        return super().run_cli(db, *args, **kw)

    def _mkdb(self, path, stamps):
        con = sqlite3.connect(str(path))
        con.executescript(fx.SCHEMA)
        now = int(time.time() * 1000)
        con.execute("insert into session (id, project_id, slug, directory, title, title_source,"
                    " version, time_created, time_updated) values (?,?,?,?,?, 'default', ?, ?, ?)",
                    (fx.SID["a"], "proj_a", "slug-a", "/tmp/a", "t-a", "4.2.0", now, now))
        payload = []
        for i, st in enumerate(stamps):
            payload.append(("r%06d" % i, "lr%06d" % i, fx.SID["a"], None, "main_turn",
                            fx.PROVIDER, fx.FAST, "completed", st, st + 200, st + 5000, 500))
        con.executemany("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                        " query_source, provider_id, model_id, status, started_at, first_token_at,"
                        " completed_at, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?)", payload)
        con.commit()
        con.close()

    def _stamps(self, counts_by_day):
        now = int(time.time() * 1000)
        day0 = (now + self.TZ_MS) // 86400000 * 86400000 - self.TZ_MS   # 本地今天 00:00
        out = []
        for off_days, n in counts_by_day:
            base = day0 - off_days * 86400000
            for k in range(n):
                out.append(base + (k % 8) * 3600000 + (k % 3600) * 100)
        return out, day0

    def _cli(self, db, body):
        out = self.run_cli(db, "perf", "overview", json.dumps(body))
        self.assertEqual(out.returncode, 0, out.stderr[-300:] or out.stdout[-300:])
        return json.loads(out.stdout)

    def test_truncated_scan_marks_uncovered_and_partial_buckets(self):
        """>20000 行降序扫描触顶：今天桶 complete、切点所在日 partial、更早的日 uncovered
        （requests 0 是「没读到」，不是「没有请求」）；coverage.total 只报实际扫到的行数。"""
        db = self.dir / "trunc" / "db.sqlite"
        stamps, day0 = self._stamps([(1, 15000), (2, 6000), (3, 3000)])   # 24000 行 > 20000（去时爆：锚昨天＝永远完整日）
        day0 -= 86400000
        self.dir.joinpath("trunc").mkdir(parents=True, exist_ok=True)
        self._mkdb(db, stamps)
        env = self._cli(db, {"scope": {"kind": "all"}, "granularity": "day", "days": 4,
                             "tz_offset_min": self.TZ})
        self.assertTrue(env["coverage"]["truncated"], "24000 行必须触顶")
        self.assertEqual(env["coverage"]["total"], 20000, "coverage.total=实际扫描行数（不是全库总数）")
        slots = {b["from_ms"]: b for b in env["data"]["buckets"]}
        self.assertEqual(len(slots), 4, "四个自然日各一槽（今天空槽＋锚日三天）")
        today = slots[day0]
        yesterday = slots[day0 - 86400000]
        day_before = slots[day0 - 2 * 86400000]
        self.assertEqual(today["cov"], "complete", "切点之后的桶扫描完整")
        self.assertEqual(sum(b["requests"] for b in env["data"]["buckets"] if b["cov"] == "complete"),
                         15000, "完整桶的行数与写入一致")
        self.assertEqual(yesterday["cov"], "partial", "截断切点落在昨日内：只读到后半段")
        self.assertGreater(yesterday["requests"], 0)
        self.assertLess(yesterday["requests"], 6000, "partial 桶不是全部行")
        self.assertEqual(day_before["cov"], "uncovered", "切点之前的桶没有被读取")
        self.assertEqual(day_before["requests"], 0, "未读桶行数为 0，但 cov 已标未读取（不冒充零请求）")

    def test_truncation_cut_at_day_boundary_with_ties_marks_partial(self):
        """R1-P2 复现：切点恰在本地日界且同刻并列（LIMIT 在并列值中间断开）——
        边界桶必须 partial（60 行只读到 40 的情形），不得冒充 complete。"""
        now = int(time.time() * 1000)
        day0 = (now + self.TZ_MS) // 86400000 * 86400000 - self.TZ_MS
        # 扫描/分桶轴＝started_at：并列 10 行的 started_at 恰＝本地日界 day0
        day0 -= 86400000   # 去时爆：锚昨天＝永远完整日
        stamps = [day0 + (k % 8) * 3600000 + k * 7 + 1000 for k in range(19995)]   # 锚日 19995 行（started 全 > 界）
        stamps += [day0] * 10                                                      # 界上并列 10 行（started_at 恰=日界）
        stamps += [day0 - 12 * 3600000 + k for k in range(3)]                      # 前日白天 3 行
        db = self.dir / "tie" / "db.sqlite"
        self.dir.joinpath("tie").mkdir(parents=True, exist_ok=True)
        self._mkdb(db, stamps)
        env = self._cli(db, {"scope": {"kind": "all"}, "granularity": "day", "days": 3,
                             "tz_offset_min": self.TZ})
        self.assertTrue(env["coverage"]["truncated"])
        self.assertEqual(env["coverage"]["from_ms"], day0, "切点＝日界（并列值中间断开）")
        slots = {b["from_ms"]: b for b in env["data"]["buckets"]}
        self.assertEqual(slots[day0]["cov"], "partial", "边界桶：并列 10 行只读到 5，不冒充 complete")
        self.assertEqual(slots[day0]["requests"], 20000, "读到的行如实入桶")
        self.assertEqual(slots[day0 - 86400000]["cov"], "uncovered", "切点之前的桶未被读取")

    def test_untruncated_scan_marks_all_complete(self):
        """不触顶时整窗扫全：空桶就是真的零请求，全部 complete（不误伤诚实空档）。"""
        db = self.dir / "small" / "db.sqlite"
        self.dir.joinpath("small").mkdir(parents=True, exist_ok=True)
        stamps, _day0 = self._stamps([(1, 5), (3, 3)])   # 去时爆：锚昨天（永远完整）；前日真空档
        self._mkdb(db, stamps)
        env = self._cli(db, {"scope": {"kind": "all"}, "granularity": "day", "days": 5,
                             "tz_offset_min": self.TZ})
        self.assertFalse(env["coverage"]["truncated"])
        for b in env["data"]["buckets"]:
            self.assertEqual(b["cov"], "complete", "未触顶：每桶都完整（含真空档）")
        self.assertEqual(sum(b["requests"] for b in env["data"]["buckets"]), 8)


class PerfOverviewModelStatsTests(EnvCase):
    """V4.5 双栏排行的 overview 数据增量（specs/raxbox-performance.md §8 V4.5「数据增量」）：
    范围级与桶级 model_stats 与桶的 weighted_tps 取自同一份有效请求流；范围级完整列出
    （不被既有「前 4 个＋other」的桶 models 截断），超 50 组才折入 other 并标截断。"""

    DAY = 86400000

    def _tz(self):   # 夹具按本机本地日落位，查询偏移也用本机当前偏移（不写死 480）
        return int(time.localtime().tm_gmtoff) // 60

    def _cli(self, db, body, extra_env=None):
        out = self.run_cli(db, "perf", "overview", json.dumps(body), extra_env=extra_env)
        self.assertEqual(out.returncode, 0, out.stderr[-300:] or out.stdout[-300:])
        return json.loads(out.stdout)

    def _db_rows(self, db, sids):
        """从库里读回夹具行（dict 形状，供 _perf_request_metrics 用），期望值不另抄常数。"""
        con = sqlite3.connect(str(db))
        con.row_factory = sqlite3.Row
        marks = ",".join("?" * len(sids))
        rows = [dict(r) for r in con.execute(
            "select id, turn_id, query_source, provider_id, model_id, status, started_at, first_token_at,"
            " completed_at, time_to_first_token_ms, output_tokens, reasoning_tokens, retry_count, error_type"
            " from model_usage where session_id in (%s) order by started_at" % marks, tuple(sids))]
        con.close()
        return rows

    def _expected(self, rows, since_ms=None):
        acc = {}
        for row in rows:
            if since_ms is not None and row["started_at"] < since_ms:
                continue
            m = zusage._perf_request_metrics(row, frozenset())
            e = acc.setdefault((row["provider_id"], row["model_id"]), [0, 0, 0, 0])
            e[0] += 1
            if m["eligible"]:
                e[1] += 1
                e[2] += m["output_tokens"]
                e[3] += m["gen_ms"]
        return acc

    def _check(self, entries, want):
        got = {(m["provider_id"], m["model_id"]): m for m in entries}
        self.assertEqual(set(got), set(want))
        for key, (n, e, out, gen) in want.items():
            self.assertEqual((got[key]["requests"], got[key]["eligible"], got[key]["output_tokens"], got[key]["gen_ms"]),
                             (n, e, out, gen), key)

    def test_overview_model_stats_complete_not_top_four(self):
        """覆盖：10 个模型，最快的 Model-09 只有 2 条请求（按请求数排在第五名之后）——范围级
        model_stats 完整列出全部身份（同名双供应商两行、未知身份一行），与库里的行逐条累加相等；
        既有桶 models 仍是前 4 个＋other（原义不变）。"""
        db = self.use_db("models:10:x")
        rows = self._db_rows(db, (fx.SID["models"], fx.SID["models_child"]))
        env = self._cli(db, {"scope": {"kind": "project", "session_id": fx.SID["models"]},
                             "granularity": "day", "days": 30, "tz_offset_min": self._tz(), "query_id": "hud-30d"})
        data = env["data"]
        self.assertIn("model_stats", data)
        self.assertNotIn("model_stats_truncated", data)
        self._check(data["model_stats"], self._expected(rows))
        names = [m["model_id"] for m in data["model_stats"]]
        self.assertGreaterEqual(names.index("Model-09"), 4, "最快模型按请求数排在第五名之后，仍被完整列出")
        fast = [m for m in data["model_stats"] if m["model_id"] == "Model-09"][0]
        self.assertEqual(fast["output_tokens"] * 1000.0 / fast["gen_ms"], 300.0)
        self.assertEqual({m["provider_id"] for m in data["model_stats"] if m["model_id"] == "Model-01"},
                         {fx.MODELS_PROVIDER, fx.MODELS_PROVIDER_B}, "同名不同供应商各一行")
        self.assertIn(("", ""), {(m["provider_id"], m["model_id"]) for m in data["model_stats"]}, "未知身份归自己一行")
        for b in data["buckets"]:
            if b["requests"]:
                self.assertLessEqual(len(b["models"]), 5, "既有桶 models 仍是前 4 个＋other")

    def test_overview_bucket_model_stats_and_range_sum(self):
        """桶级 model_stats 只在有请求的桶上出；各桶按模型求和＝范围级；昨天那个日桶只列该轮的模型。"""
        db = self.use_db("models:10:x")
        tz = self._tz()
        env = self._cli(db, {"scope": {"kind": "project", "session_id": fx.SID["models"]},
                             "granularity": "day", "days": 7, "tz_offset_min": tz, "query_id": "hud-7d"})
        buckets = env["data"]["buckets"]
        nonempty = [b for b in buckets if b["requests"]]
        self.assertTrue(nonempty)
        for b in buckets:
            self.assertEqual("model_stats" in b, b["requests"] > 0, "空桶不出 model_stats")
        merged = {}
        for b in nonempty:
            for m in b["model_stats"]:
                e = merged.setdefault((m["provider_id"], m["model_id"]), [0, 0, 0, 0])
                e[0] += m["requests"]
                e[1] += m["eligible"]
                e[2] += m["output_tokens"]
                e[3] += m["gen_ms"]
        self._check(env["data"]["model_stats"], merged)
        yesterday = [b for b in nonempty if not b["ongoing"]][-1]
        self.assertEqual(sum(m["requests"] for m in yesterday["model_stats"]), yesterday["requests"])
        self.assertEqual(sum(m["output_tokens"] for m in yesterday["model_stats"]), yesterday["output_tokens"])
        self.assertEqual(sum(m["gen_ms"] for m in yesterday["model_stats"]), yesterday["gen_ms"])
        hist = [m for m in yesterday["model_stats"] if m["model_id"].startswith("Model-")]
        self.assertEqual(len(hist), 1, "历史轮是单模型轮：昨天的日桶只列一个模型")

    def test_overview_hour_bucket_includes_subagent_and_last_model(self):
        """今天的小时桶含确认归属之外的子会话请求（同项目）；last_model＝作用域内最新一条顶层主请求。"""
        db = self.use_db("models:10:x")
        env = self._cli(db, {"scope": {"kind": "project", "session_id": fx.SID["models"]},
                             "granularity": "hour", "days": 1, "tz_offset_min": self._tz()})
        nonempty = [b for b in env["data"]["buckets"] if b["requests"]]
        self.assertTrue(nonempty, "最新一轮落在今天的小时桶里")
        sub = [m for b in nonempty for m in b["model_stats"] if m["model_id"] == "Model-03"]
        self.assertEqual(sum(m["requests"] for m in sub), 2, "子会话的子代理请求进项目作用域的桶")
        self.assertEqual(env["data"]["last_model"], {"provider_id": fx.MODELS_PROVIDER_B, "model_id": "Model-01"})

    def test_overview_model_stats_truncated_scan(self):
        """扫描触顶：范围级 model_stats 只统计读到的行（Σrequests＝coverage.total），截断位如实。"""
        db = self.dir / "trunc-ms" / "db.sqlite"
        self.dir.joinpath("trunc-ms").mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(str(db))
        con.executescript(fx.SCHEMA)
        now = int(time.time() * 1000)
        tz_ms = self._tz() * 60000
        day0 = (now + tz_ms) // self.DAY * self.DAY - tz_ms
        con.execute("insert into session (id, project_id, slug, directory, title, version, title_source,"
                    " time_created, time_updated) values (?,?,?,?,?,?,'default',?,?)",
                    (fx.SID["a"], "proj_a", "slug-a", "/tmp/a", "t-a", "4.2.0", now, now))
        payload, stamps = [], []
        base1, base2 = day0 - self.DAY + 3600000, day0 - 2 * self.DAY + 3600000
        for i in range(14000):   # 昨天：A／B 交替各 7000（时刻严格递增，避免并列）
            st = base1 + i * 1000
            payload.append(("ra%05d" % i, "lra%05d" % i, fx.SID["a"], None, "main_turn", fx.PROVIDER,
                            fx.FAST if i % 2 == 0 else fx.REASON, "completed", st, st + 200, st + 5000, 500))
            stamps.append(st)
        for i in range(10000):   # 前天：全是 COVER（只读到最新的 6000 条）
            st = base2 + i * 1000
            payload.append(("rc%05d" % i, "lrc%05d" % i, fx.SID["a"], None, "main_turn", fx.PROVIDER,
                            fx.COVER, "completed", st, st + 200, st + 5000, 500))
            stamps.append(st)
        con.executemany("insert into model_usage (id, logical_request_id, session_id, turn_id, query_source,"
                        " provider_id, model_id, status, started_at, first_token_at, completed_at, output_tokens)"
                        " values (?,?,?,?,?,?,?,?,?,?,?,?)", payload)
        con.commit()
        con.close()
        env = self._cli(db, {"scope": {"kind": "all"}, "granularity": "day", "days": 4, "tz_offset_min": self._tz()},
                        extra_env={"ZUSAGE_PERF_HIST_SCAN_MAX": "20000"})
        self.assertTrue(env["coverage"]["truncated"])
        got = {(m["provider_id"], m["model_id"]): m for m in env["data"]["model_stats"]}
        self.assertEqual((got[(fx.PROVIDER, fx.FAST)]["requests"], got[(fx.PROVIDER, fx.REASON)]["requests"],
                          got[(fx.PROVIDER, fx.COVER)]["requests"]), (7000, 7000, 6000))
        self.assertEqual(sum(m["requests"] for m in got.values()), env["coverage"]["total"])
        partial = [b for b in env["data"]["buckets"] if b["cov"] == "partial"]
        self.assertEqual(len(partial), 1)
        self.assertEqual([m["model_id"] for m in partial[0]["model_stats"]], [fx.COVER])
        self.assertEqual(env["data"]["last_model"], {"provider_id": fx.PROVIDER, "model_id": fx.REASON},
                         "昨天最后一条（st 最大）是奇数 i → REASON")

    def test_overview_model_stats_cap_fifty(self):
        """68 个身份（65 名＋B/Model-01 同名族＋空串身份＋星火，:x 变体）→ 范围级 50 组＋other、model_stats_truncated；桶里只引用这 50 组与 other。"""
        db = self.use_db("models:65:x")
        env = self._cli(db, {"scope": {"kind": "project", "session_id": fx.SID["models"]},
                             "granularity": "day", "days": 30, "tz_offset_min": self._tz(), "query_id": "hud-30d"})
        data = env["data"]
        self.assertTrue(data["model_stats_truncated"])
        self.assertEqual(len(data["model_stats"]), 51)
        rows = self._db_rows(db, (fx.SID["models"], fx.SID["models_child"]))
        self.assertEqual(sum(m["requests"] for m in data["model_stats"]), len(rows), "折并不丢请求数")
        keys = {(m["provider_id"], m["model_id"]) for m in data["model_stats"]}
        for b in data["buckets"]:
            for m in b.get("model_stats", []):
                self.assertIn((m["provider_id"], m["model_id"]), keys, "桶里的身份都在范围级名单里（或 other）")


if __name__ == "__main__":
    unittest.main()
