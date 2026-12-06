# -*- coding: utf-8 -*-
"""usage-detail P4 视图（trend / percentiles）与费用派生键的隔离回归
（specs/usage-detail-history.md，DEC-13）。全部合成内存库，绝不读真实库；
DST 用例经 TZ 环境变量 + time.tzset 注入 America/New_York。"""
import json
import os
import sqlite3
import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import zusage  # noqa: E402

NOW = int(time.time() * 1000)
HOUR = 3600000
DAY = 86400000

_SCHEMA = """
CREATE TABLE session (
    id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, project_id TEXT,
    time_created INTEGER, time_updated INTEGER,
    summary_additions INTEGER, summary_deletions INTEGER, summary_files INTEGER
);
CREATE TABLE model_usage (
    id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, trace_id TEXT, query_source TEXT,
    provider_id TEXT, model_id TEXT, status TEXT,
    started_at INTEGER, first_token_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, time_to_first_token_ms INTEGER, tool_call_count INTEGER,
    input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
    cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER,
    error_type TEXT, retry_count INTEGER, cancelled_by_user INTEGER,
    assistant_message_id TEXT, computed_total_tokens INTEGER
);
CREATE TABLE turn_usage (
    session_id TEXT, turn_id TEXT, status TEXT, started_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, model_request_count INTEGER, model_retry_count INTEGER,
    tool_call_count INTEGER, tool_error_count INTEGER,
    input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
    cache_read_input_tokens INTEGER, cancelled_by_user INTEGER, context_exceeded INTEGER,
    error_type TEXT, user_message_id TEXT
);
"""


def fresh_con():
    con = sqlite3.connect(":memory:")
    con.executescript(_SCHEMA)
    return con


def add_session(con, sid, title="T", directory="/proj", project_id="proj", parent_id=None):
    con.execute("INSERT INTO session VALUES (?,?,?,?,?,?,?,0,0,0)",
                (sid, parent_id, title, directory, project_id, NOW - 900000, NOW - 1000))


def add_row(con, rid, sid, turn="t1", source="main_turn", provider="zhipu",
            model="glm-5.3", status="completed", started=None, first=None,
            completed=None, dur=2000, ttft=500, inp=0, out=100, reas=0, cw=0,
            cr=0, total=None):
    if total is None:
        total = inp + out
    con.execute(
        """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
           model_id, status, started_at, first_token_at, completed_at, duration_ms,
           time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
           cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (rid, sid, turn, source, provider, model, status, started, first, completed,
         dur, ttft, inp, out, reas, cw, cr, total))


def run_query(con, body):
    return zusage._ud_query(con, body)


class CountingCon:
    def __init__(self, con):
        self._con = con
        self.sqls = []

    def execute(self, sql, params=()):
        flat = " ".join(sql.split())
        if not (flat.startswith("EXPLAIN") or flat.startswith("PRAGMA")):
            self.sqls.append(flat)
        return self._con.execute(sql, params)

    def close(self):
        self._con.close()


class TZContext:
    """POSIX TZ 注入（DST 用例）；Windows / 无 tzset 平台跳过。"""

    def __init__(self, tz):
        self.tz = tz
        self.prev = None

    def __enter__(self):
        if not hasattr(time, "tzset"):
            self.skip = True
            return self
        self.skip = False
        self.prev = os.environ.get("TZ")
        os.environ["TZ"] = self.tz
        time.tzset()
        return self

    def __exit__(self, *exc):
        if not getattr(self, "skip", True):
            if self.prev is None:
                os.environ.pop("TZ", None)
            else:
                os.environ["TZ"] = self.prev
            time.tzset()
        return False


class HistoryBase(unittest.TestCase):
    def setUp(self):
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())

    def tearDown(self):
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())


class TrendBucketTests(HistoryBase):
    """小时/日桶边界、粒度切换、跨午夜、未来桶、q 忽略、sort 白名单。"""

    def _mk(self, body, con=None):
        return run_query(con or self.con, body)

    def test_hour_bucket_boundary_unique(self):
        con = fresh_con()
        add_session(con, "s1")
        h0 = NOW - (NOW % HOUR) - HOUR   # 某整点
        # 恰在整点边界的行归属唯一：h0-1 → 前桶；h0 → 后桶
        add_row(con, "b0", "s1", completed=h0 - 1, started=h0 - 500, first=h0 - 200)
        add_row(con, "b1", "s1", completed=h0, started=h0 - 500, first=h0 - 200)
        env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                              "filters": {"fromMs": h0 - HOUR, "toMs": h0 + HOUR}})
        self.assertEqual(env["meta"]["bucket"], "hour")
        by_start = {it["startMs"]: it for it in env["items"]}
        self.assertEqual(by_start[h0 - HOUR]["requests"], 1)
        self.assertEqual(by_start[h0]["requests"], 1)   # 整点行只入后桶

    def test_granularity_switch_at_48h(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "g1", "s1", completed=NOW - 1000)
        base = NOW - (NOW % HOUR)
        add_row(con, "inw", "s1", completed=base - 1000, started=base - 1500,
                first=base - 1200)   # 行须落在窗内，否则空态短路无 meta.bucket
        env_h = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                                "filters": {"fromMs": base - 48 * HOUR, "toMs": base}})
        self.assertEqual(env_h["meta"]["bucket"], "hour")
        env_d = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                                "filters": {"fromMs": base - 48 * HOUR - 1, "toMs": base}})
        self.assertEqual(env_d["meta"]["bucket"], "day")

    def test_day_bucket_local_midnight_and_cross_midnight(self):
        con = fresh_con()
        add_session(con, "s1")
        midnight = zusage._ud_local_midnight_ms(NOW)   # 本地日历零点（机器时区任意）
        add_row(con, "d0", "s1", completed=midnight - 1, started=midnight - 500, first=midnight - 200)
        add_row(con, "d1", "s1", completed=midnight, started=midnight - 500, first=midnight - 200)
        env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                              "filters": {"fromMs": midnight - 2 * DAY, "toMs": midnight + DAY}})
        self.assertEqual(env["meta"]["bucket"], "day")   # 3 天窗 > 48h → 日桶
        # MAJOR-3 后轴起点=数据覆盖窗（首行 midnight−1 所在日零点）→ 2 个日桶
        self.assertEqual(len(env["items"]), 2)
        tot = [it["total"] for it in env["items"]]
        self.assertEqual(tot, [100, 100])        # 跨午夜两行分属相邻两日（恰零点行入新日）

    def test_future_buckets_missing_not_zero(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "f1", "s1", completed=NOW - 2000, started=NOW - 2500, first=NOW - 2200)
        env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                              "filters": {"fromMs": NOW - HOUR, "toMs": NOW + 3 * HOUR}})
        states = [it["state"] for it in env["items"]]
        self.assertIn("partial", states)   # 当前桶
        self.assertIn("missing", states)   # 未来桶
        for it in env["items"]:
            if it["state"] == "missing" and it["startMs"] > NOW:
                self.assertEqual(it["total"], 0)   # 不画 0：状态承载，键仍在
        self.assertEqual(env["status"], "partial")

    def test_q_and_model_ignored_for_trend(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "q1", "s1", model="glm-5.3", completed=NOW - 1000)
        env0 = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                               "filters": {"fromMs": NOW - HOUR, "toMs": NOW}})
        env1 = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                               "filters": {"fromMs": NOW - HOUR, "toMs": NOW,
                                           "q": "nomatch-zz", "model": "other"}})
        self.assertEqual([it["total"] for it in env0["items"]],
                         [it["total"] for it in env1["items"]])   # q/model 忽略

    def test_sort_whitelist_and_cursor_rejected(self):
        con = fresh_con()
        env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                              "filters": {"sort": "token_desc"}})
        self.assertEqual(env["reason"], "bad_request")
        env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                              "filters": {"sort": "time_desc"}, "cursor": "{}"})
        self.assertEqual(env["reason"], "bad_request")
        env = run_query(con, {"view": "percentiles", "scope": {"kind": "today"},
                              "filters": {"sort": "time_desc"}})
        self.assertEqual(env["reason"], "bad_request")
        env = run_query(con, {"view": "percentiles", "scope": {"kind": "today"}, "cursor": "{}"})
        self.assertEqual(env["reason"], "bad_request")

    def test_turn_scope_unsupported(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "t1", "s1", turn="tt", completed=NOW - 1000)
        env = run_query(con, {"view": "trend",
                              "scope": {"kind": "turn", "sessionId": "s1"}})
        self.assertEqual((env["ok"], env["status"], env["reason"]),
                         (False, "unavailable", "scope_unsupported"))


class DSTTests(HistoryBase):
    """DST 春跳/秋回（America/New_York 2026-03-08 / 2026-11-01）与昨日对比。"""

    SPRING = (2026, 3, 8)      # 02:00→03:00，当地日 23h
    FALL = (2026, 11, 1)       # 02:00→01:00，当地日 25h

    def _midnight(self, y, m, d):
        return int(time.mktime((y, m, d, 0, 0, 0, 0, 0, -1))) * 1000

    def test_spring_forward_day_is_23h(self):
        with TZContext("America/New_York") as tz:
            if getattr(tz, "skip", True):
                self.skipTest("无 tzset")
            m8 = self._midnight(*self.SPRING)
            m9 = self._midnight(2026, 3, 9)
            self.assertEqual(m9 - m8, 23 * HOUR)   # 春跳日墙钟 23 小时
            rows = []
            con = fresh_con()
            add_session(con, "s1")
            for i in range(6):
                ts = m8 + 8 * HOUR + i * HOUR   # 08:00..13:00（EDT）
                rows.append(("s%02d" % i, "s1", "t1", "main_turn", "zhipu", "glm-5.3",
                             "completed", ts - 500, ts - 200, ts, 300, 100, 1, 1, 0, 0, 0, 2))
            con.executemany(
                """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
                   model_id, status, started_at, first_token_at, completed_at, duration_ms,
                   time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
                   cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", rows)
            env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                                  "filters": {"fromMs": m8, "toMs": m9}})
            self.assertEqual(env["meta"]["bucket"], "hour")
            self.assertEqual(len(env["items"]), 23)   # 23 个 epoch 桶
            labels = [it["label"] for it in env["items"]]
            self.assertNotIn("03-08 02:00", labels)   # 春跳缺失钟点：02:00 标签不存在
            self.assertEqual(len(labels), 23)

    def test_fall_back_day_is_25h(self):
        with TZContext("America/New_York") as tz:
            if getattr(tz, "skip", True):
                self.skipTest("无 tzset")
            m1 = self._midnight(*self.FALL)
            m2 = self._midnight(2026, 11, 2)
            self.assertEqual(m2 - m1, 25 * HOUR)   # 秋回日墙钟 25 小时
            con = fresh_con()
            add_session(con, "s1")
            add_row(con, "fb", "s1", completed=m1 + HOUR, started=m1 + HOUR - 400,
                    first=m1 + HOUR - 100)   # 空窗会被空态短路，先给一行
            env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                                  "filters": {"fromMs": m1, "toMs": m2}})
            self.assertEqual(len(env["items"]), 25)   # 25 个 epoch 桶
            labels = [it["label"] for it in env["items"]]
            dup = [x for x in labels if labels.count(x) > 1]
            self.assertEqual(len(dup), 2)   # 01:00 重复钟点：两桶按 epoch 序并立
            self.assertEqual(len(set(dup)), 1)
            starts = [it["startMs"] for it in env["items"]]
            self.assertEqual(starts, sorted(starts))   # 桶身份是 startMs

    def _label(self, ts):
        return time.strftime("%m-%d %H:00", time.localtime(ts // 1000))

    def test_compare_only_for_today_and_zero_denominator(self):
        con = fresh_con()
        add_session(con, "s1")
        midnight = zusage._ud_local_midnight_ms(NOW)
        # 昨日 05:00 有行（覆盖窗含昨日），前天更早也有行 → 昨日 03:00 桶 explicit-zero（0 分母不产生百分比）
        add_row(con, "old", "s1", completed=midnight - 3 * DAY, started=midnight - 3 * DAY - 500,
                first=midnight - 3 * DAY - 200)
        add_row(con, "y1", "s1", completed=midnight - 19 * HOUR, started=midnight - 19 * HOUR - 500,
                first=midnight - 19 * HOUR - 200)
        add_row(con, "t1", "s1", completed=NOW - 1000, started=NOW - 1500, first=NOW - 1200)
        next_mid = zusage._ud_local_midnight_ms(midnight + DAY + HOUR)
        env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                              "filters": {"fromMs": midnight, "toMs": next_mid}})
        self.assertEqual(env["meta"].get("compare"), "yesterday_hourly")   # 窗端=明日零点
        compare_rows = [it for it in env["items"] if "compareTotal" in it]
        self.assertTrue(compare_rows)
        zero_cmp = [it for it in compare_rows if it["compareTotal"] == 0]
        self.assertTrue(zero_cmp)
        self.assertIn(zero_cmp[0]["compareState"], ("explicit-zero", "missing"))
        # 非今日范围不带 compare
        env2 = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                               "filters": {"fromMs": NOW - 5 * DAY, "toMs": NOW}})
        self.assertIsNone(env2["meta"].get("compare"))

    def test_dst_misaligned_when_yesterday_is_23h(self):
        with TZContext("America/New_York") as tz:
            if getattr(tz, "skip", True):
                self.skipTest("无 tzset")
            m9 = self._midnight(2026, 3, 9)   # 钉「今日」=3/9（24h），昨日=3/8 春跳日（23h）
            m10 = self._midnight(2026, 3, 10)   # 窗端=明日零点（compare 触发条件）
            fixed_now = m9 + 6 * HOUR
            orig_now = zusage._ud_trend_now
            zusage._ud_trend_now = lambda: fixed_now
            try:
                con = fresh_con()
                add_session(con, "s1")
                add_row(con, "y", "s1", completed=m9 - 5 * HOUR, started=m9 - 5 * HOUR - 400,
                        first=m9 - 5 * HOUR - 100)
                add_row(con, "t", "s1", completed=m9 + 5 * HOUR, started=m9 + 5 * HOUR - 400,
                        first=m9 + 5 * HOUR - 100)
                env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                                      "filters": {"fromMs": m9, "toMs": m10}})
                self.assertEqual(env["meta"].get("compare"), "yesterday_hourly")
                self.assertEqual(env["warnings"].count("dst_misaligned"), 1)   # 一次
                paired = [it for it in env["items"] if "compareTotal" in it]
                self.assertTrue(paired)   # 05:00/06:00 钟点桶有昨日对比
                # 昨日 02:00 钟点不存在 → 今日轴内不存在该桶；相邻对不上的钟点省键由
                # 钟点映射自然承载（键缺失=无对比）
                self.assertTrue(all(it["state"] in ("observed", "explicit-zero", "missing",
                                                    "partial") for it in env["items"]))
            finally:
                zusage._ud_trend_now = orig_now


class P4ReviewFixTests(HistoryBase):
    """P4-A05-review 修复回归：MAJOR-1（昨日状态机用昨日自身覆盖窗）、MINOR-5
    （NULL/空模型名组入 coverage）、compare 触发窗端、空态三键省略。"""

    def test_compare_states_use_yesterday_own_coverage(self):
        """MAJOR-1：昨日同时钟有数据 → compareState=observed 且 compareTotal 数值
        正确；昨日同时钟之前无数据 → missing；之后无数据 → explicit-zero。"""
        con = fresh_con()
        add_session(con, "s1")
        midnight = zusage._ud_local_midnight_ms(NOW)
        elapsed = NOW - midnight
        ts_t = midnight + max(1000, elapsed // 2)   # 今日半程的桶：恒在今日窗内
        ts_y = ts_t - DAY                            # 昨日同一钟点（DST 日跳过运行属已知边界）
        add_row(con, "y", "s1", completed=ts_y, started=ts_y - 500, first=ts_y - 200,
                inp=30, out=7, reas=0, cw=0, cr=0, total=37)
        add_row(con, "t", "s1", completed=ts_t, started=ts_t - 500, first=ts_t - 200,
                inp=10, out=2, reas=0, cw=0, cr=0, total=12)
        env = run_query(con, {"view": "trend", "scope": {"kind": "today"}})
        self.assertEqual(env["meta"].get("compare"), "yesterday_hourly")
        clock_t = zusage._ud_hour_clock(ts_t)
        clock_y = zusage._ud_hour_clock(ts_y)
        paired = {(zusage._ud_hour_clock(it["startMs"])): it
                  for it in env["items"] if "compareTotal" in it}
        self.assertIn(clock_t, paired)   # 昨日同时钟桶已配对
        hit = paired[clock_t]
        self.assertEqual(hit["compareState"], "observed")   # 修复前恒 missing
        self.assertEqual(hit["compareTotal"], 37)           # 变化率分子正确
        for clock, it in paired.items():
            if clock < clock_y:
                self.assertEqual(it["compareState"], "missing")        # 昨日覆盖窗史前
            elif clock > clock_y:
                self.assertEqual(it["compareState"], "explicit-zero")  # 覆盖窗内无行

    def test_pricing_coverage_includes_null_model_group(self):
        """MINOR-5：NULL / 空模型名组计入 default 档 → Σ三档 = totalTokens 恒成立，
        并触发 empty_model_group。"""
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "k1", "s1", model="glm-5.3", provider="zhipu", completed=NOW - 2000,
                inp=100, out=10, reas=0, cw=0, cr=0, total=110)
        add_row(con, "k2", "s1", model=None, provider="zhipu", completed=NOW - 1000,
                inp=30, out=3, reas=0, cw=0, cr=0, total=33)
        env = run_query(con, {"view": "cost", "scope": {"kind": "all_projects"}})
        cov = env["meta"]["pricingCoverage"]
        self.assertEqual(cov["exactTokens"] + cov["fuzzyTokens"] + cov["defaultTokens"],
                         cov["totalTokens"])
        self.assertEqual(cov["totalTokens"], 143)
        self.assertEqual(cov["defaultTokens"], 33)
        self.assertIn("empty_model_group", env["warnings"])

    def test_compare_requires_exact_today_window(self):
        """compare 触发：非 today scope 须 [今日零点, 明日零点) 恰窗；半窗不触发。"""
        con = fresh_con()
        add_session(con, "s1")
        midnight = zusage._ud_local_midnight_ms(NOW)
        next_mid = zusage._ud_local_midnight_ms(midnight + DAY + HOUR)
        add_row(con, "t", "s1", completed=NOW - 1000, started=NOW - 1500, first=NOW - 1200)
        env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                              "filters": {"fromMs": midnight, "toMs": NOW}})   # 半窗
        self.assertIsNone(env["meta"].get("compare"))
        env2 = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                               "filters": {"fromMs": midnight, "toMs": next_mid}})
        self.assertEqual(env2["meta"].get("compare"), "yesterday_hourly")

    def test_empty_trend_omits_range_keys(self):
        """空态（零数据 trend 仍返回桶点数组）不发 dataTimeRange{0,0}/coverage。"""
        con = fresh_con()
        env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                              "filters": {"fromMs": NOW - DAY, "toMs": NOW}})
        self.assertEqual(env["status"], "empty")
        self.assertNotIn("dataTimeRange", env)
        self.assertNotIn("coverage", env)
        self.assertNotIn("nextCursor", env)


class TrendHistoryWindowTests(HistoryBase):
    """MAJOR-3：session/project 长历史趋势轴 = 数据实际覆盖窗 ∩ 366 天帽。"""

    def _hist(self, rows_spec, sid="m1"):
        con = fresh_con()
        add_session(con, sid, directory="/p", project_id="pP")
        for rid, ts in rows_spec:
            add_row(con, rid, sid, completed=ts, started=ts - 500, first=ts - 200,
                    inp=10, out=2, reas=0, cw=0, cr=0, total=12)
        con.commit()
        return con

    def _observed(self, env):
        return [it for it in env["items"] if it["state"] == "observed"]

    def test_session_400d_history_clamped_to_366(self):
        base = NOW - 3 * DAY
        rows = [("h%03d" % k, base - k * 2 * DAY) for k in range(200)]   # 跨 ~401 天
        con = self._hist(rows)
        env = run_query(con, {"view": "trend", "scope": {"kind": "session",
                                                          "sessionId": "m1"}})
        self.assertEqual(env["status"], "partial")   # 当前日桶含真实 now
        self.assertIn("range_clamped", env["warnings"])
        self.assertEqual(len(env["items"]), 366)     # 日桶 ≤ 366
        # 钳帽分支轴起点对齐本地日零点；366 天窗遇 DST 折叠可达 367 桶 → 保尾截头，
        # 首桶可能后移一天（0.9 天内）
        self.assertGreaterEqual(env["items"][0]["startMs"], NOW - 367 * DAY)
        self.assertLessEqual(env["items"][0]["startMs"], NOW - 365 * DAY)
        expected = sum(1 for k in range(200) if base - k * 2 * DAY >= NOW - 366 * DAY)
        self.assertEqual(len(self._observed(env)), expected)   # observed=窗内有数据的天数
        self.assertEqual(sum(it["total"] for it in self._observed(env)), 12 * expected)

    def test_session_young_history_no_clamp(self):
        base = NOW - 60 * DAY
        rows = [("y%02d" % k, base - k * 5 * DAY) for k in range(12)]
        con = self._hist(rows)
        env = run_query(con, {"view": "trend", "scope": {"kind": "session",
                                                          "sessionId": "m1"}})
        self.assertNotIn("range_clamped", env["warnings"])
        oldest = base - 11 * 5 * DAY   # k=0..11 → 最早行 base−55d（session 窗为 [0,now) 全历史）
        self.assertEqual(env["items"][0]["startMs"],
                         zusage._ud_local_midnight_ms(oldest))   # 轴从最早行所在日零点起
        self.assertLessEqual(len(env["items"]), 366)
        self.assertEqual(len(self._observed(env)), 12)

    def test_empty_session_trend_short_circuits(self):
        con = fresh_con()
        add_session(con, "m1", directory="/p", project_id="pP")
        env = run_query(con, {"view": "trend", "scope": {"kind": "session",
                                                          "sessionId": "m1"}})
        self.assertEqual(env["status"], "empty")
        self.assertEqual(env["items"], [])
        self.assertNotIn("dataTimeRange", env)

    def test_project_scope_same_window_semantics(self):
        # project 缺省窗是 7 天（§4.1），与 session 的 [0,now) 不同；同①的 400 天
        # 语义走显式窗（>366 天 → 窗级 clamp + range_clamped，轴 ≤366 桶）。
        base = NOW - 3 * DAY
        rows = [("p%03d" % k, base - k * 2 * DAY) for k in range(200)]
        con = self._hist(rows)
        env = run_query(con, {"view": "trend",
                              "scope": {"kind": "project", "directory": "/p",
                                        "projectId": "pP"},
                              "filters": {"fromMs": NOW - 400 * DAY, "toMs": NOW}})
        self.assertIn("range_clamped", env["warnings"])
        self.assertGreaterEqual(env["items"][0]["startMs"], NOW - 368 * DAY)
        self.assertLessEqual(env["items"][0]["startMs"], NOW - 365 * DAY)
        expected = sum(1 for k in range(200) if base - k * 2 * DAY >= NOW - 366 * DAY)
        self.assertEqual(len(self._observed(env)), expected)
        self.assertLessEqual(len(env["items"]), 366)

    def test_axis_start_on_dst_day_is_local_midnight(self):
        with TZContext("America/New_York") as tz:
            if getattr(tz, "skip", True):
                self.skipTest("无 tzset")
            m1 = int(time.mktime((2026, 11, 1, 0, 0, 0, 0, 0, -1))) * 1000  # 秋回 25h 日零点
            con = fresh_con()
            add_session(con, "m1")
            add_row(con, "d1", "m1", completed=m1 + HOUR, started=m1 + HOUR - 400,
                    first=m1 + HOUR - 100)
            env = run_query(con, {"view": "trend", "scope": {"kind": "session",
                                                              "sessionId": "m1"}})
            self.assertEqual(env["items"][0]["startMs"], m1)   # 轴起点=首行所在本地日零点
            self.assertEqual(env["items"][0]["label"],
                             time.strftime("%Y-%m-%d", time.localtime(m1 // 1000)))
            self.assertNotIn("range_clamped", env["warnings"])

    def test_today_hour_buckets_bounded(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "t1", "s1", completed=NOW - 1000, started=NOW - 1500, first=NOW - 1200)
        env = run_query(con, {"view": "trend", "scope": {"kind": "today"}})
        self.assertEqual(env["meta"]["bucket"], "hour")
        self.assertLessEqual(len(env["items"]), 25)   # 今日小时桶 ≤ 25


class SampleCapTests(HistoryBase):
    """行数帽 20000/20001 两态；capped 不执行第二条 SQL。"""

    def _bulk(self, n):
        con = fresh_con()
        add_session(con, "s1")
        rows = []
        for i in range(n):
            ts = NOW - (i + 1) * 1000
            rows.append(("c%06d" % i, "s1", "t1", "main_turn", "zhipu", "glm-5.3",
                         "completed", ts - 500, ts - 400, ts, 300, 100, 1, 1, 0, 0, 0, 2))
        con.executemany(
            """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
               model_id, status, started_at, first_token_at, completed_at, duration_ms,
               time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
               cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", rows)
        con.commit()
        return con

    def test_trend_cap_boundary(self):
        # 时序无关构造：窗口端固定在 NOW−2h（`_ud_window` 对显式 toMs 的钳制无副作用），
        # 状态机的「当前时刻」经 `_ud_trend_now` 钉到 NOW+30h——恒大于全部桶端
        # （最后日桶端 ≤ NOW−2h+24h = NOW+22h），partial 分支永不可达 → ready 断言
        # 与真实运行时刻/时区无关（review：本地 00:00–02:00 运行时 NOW−2h 跨零点，
        # 今日日桶含真实 now 曾误判 partial）。
        orig_now = zusage._ud_trend_now
        zusage._ud_trend_now = lambda: NOW + 30 * HOUR
        try:
            con = self._bulk(20000)
            env = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                                  "filters": {"fromMs": NOW - 5 * DAY, "toMs": NOW - 2 * HOUR}})
            self.assertEqual(env["status"], "ready")   # 无 partial 桶（钉住的 now 在全部桶端之后）
            con2 = self._bulk(20001)
            cc = CountingCon(con2)
            # 帽判定在桶状态机之前，窗口端 NOW（含全部 20001 行）也不受真实时刻影响
            env2 = run_query(cc, {"view": "trend", "scope": {"kind": "all_projects"},
                                  "filters": {"fromMs": NOW - 5 * DAY, "toMs": NOW}})
            self.assertEqual((env2["ok"], env2["status"], env2["reason"]),
                             (False, "unavailable", "sample_capped"))
            self.assertEqual(env2["meta"]["candidateRows"], 20001)
            data_sqls = [s for s in cc.sqls if "FROM model_usage" in s]
            self.assertEqual(len(data_sqls), 1, data_sqls)   # 预检即止，零行级取回
            self.assertIn("count(*)", data_sqls[0])
        finally:
            zusage._ud_trend_now = orig_now

    def test_percentiles_cap_boundary(self):
        con = self._bulk(20001)
        env = run_query(con, {"view": "percentiles", "scope": {"kind": "all_projects"},
                              "filters": {"fromMs": NOW - 5 * DAY, "toMs": NOW}})
        self.assertEqual((env["ok"], env["reason"]), (False, "sample_capped"))
        self.assertEqual(env["meta"]["candidateRows"], 20001)


class PercentileTests(HistoryBase):
    """nearest-rank 手算对拍、门控 5/20、三集独立、覆盖率分母。"""

    def _mk_rows(self, n, with_ttft=True, with_dur=True):
        """造 n 行有效速度样本：gen=1e6ms、output=1000*(i+1) → tps=i+1。"""
        con = fresh_con()
        add_session(con, "s1")
        for i in range(n):
            comp = NOW - (n - i) * 1000
            add_row(con, "p%03d" % i, "s1", completed=comp, started=comp - 1001000,
                    first=comp - 1000000, dur=1001000 if with_dur else 0,
                    ttft=100 + i if with_ttft else 0, inp=0, out=1000 * (i + 1),
                    reas=0, cw=0, cr=0, total=1000 * (i + 1))
        con.commit()
        return con

    def test_nearest_rank_matches_hand_computation(self):
        con = self._mk_rows(20)
        env = run_query(con, {"view": "percentiles", "scope": {"kind": "all_projects"},
                              "filters": {"fromMs": NOW - DAY, "toMs": NOW}})
        tps = [it for it in env["items"] if it["metric"] == "tps"][0]
        self.assertEqual(tps["sampleCount"], 20)
        self.assertEqual(tps["p50Tps"], 10)   # nearest-rank：int(10+0.999999)-1=9 → 第 10 小
        self.assertEqual(tps["p95Tps"], 19)   # nearest-rank ceil(0.95*20)=19 → 第 19 小
        ttft = [it for it in env["items"] if it["metric"] == "ttft"][0]
        self.assertEqual(ttft["p50Ms"], 109)   # sorted 100..119 的第 10 小 = 109
        dur = [it for it in env["items"] if it["metric"] == "dur"][0]
        self.assertEqual(dur["p95Ms"], 1001000)

    def test_gating_5_20_both_sides(self):
        for n, p50_on, p95_on in ((4, False, False), (5, True, False),
                                  (19, True, False), (20, True, True)):
            con = self._mk_rows(n)
            env = run_query(con, {"view": "percentiles", "scope": {"kind": "all_projects"},
                                  "filters": {"fromMs": NOW - DAY, "toMs": NOW}})
            tps = [it for it in env["items"] if it["metric"] == "tps"][0]
            self.assertEqual("p50Tps" in tps, p50_on, n)
            self.assertEqual("p95Tps" in tps, p95_on, n)
            self.assertEqual(tps["sampleCount"], n)
            if not p50_on:
                self.assertNotIn("p50Tps", tps)   # 省键不写 0

    def test_three_sets_independent_and_coverage_denominator(self):
        con = fresh_con()
        add_session(con, "s1")
        # 候选 3 行：r1 只有 ttft 有效；r2 只有 dur 有效；r3 tps+ttft+dur 全有效；另有 1 行 aux 只算 ttft/dur 候选
        add_row(con, "r1", "s1", completed=NOW - 4000, started=NOW - 5000, first=NOW - 4500,
                dur=0, ttft=300, inp=0, out=0, total=0)          # output=0 → tps 无效
        add_row(con, "r2", "s1", completed=NOW - 3000, started=NOW - 5000, first=NOW - 4500,
                dur=0, ttft=0, inp=0, out=0, total=0)            # 全无效
        add_row(con, "r3", "s1", completed=NOW - 2000, started=NOW - 5000, first=NOW - 4500,
                dur=1500, ttft=200, inp=0, out=500, total=500)   # 全有效
        add_row(con, "r4", "s1", source="aux", completed=NOW - 1000, started=NOW - 1500,
                first=NOW - 1200, dur=400, ttft=100, inp=0, out=50, total=50)  # aux：不进 tps 集
        env = run_query(con, {"view": "percentiles", "scope": {"kind": "session",
                                                               "sessionId": "s1"}})
        by = {it["metric"]: it for it in env["items"]}
        self.assertEqual(by["tps"]["candidateCount"], 4)   # 覆盖率分母=候选行数（含 aux/无效行）
        self.assertEqual(by["tps"]["sampleCount"], 1)      # 仅 r3（main_turn+有效窗口+output>0）
        self.assertEqual(by["ttft"]["sampleCount"], 3)     # r1、r3、r4（ttft/dur 不过滤来源）
        self.assertEqual(by["dur"]["sampleCount"], 2)      # r3、r4
        meta = env["meta"]
        self.assertEqual(meta["rateCoverage"], 0.9091)     # ratedOutput/totalOutput=500/550

    def test_percentile_uses_single_implementation(self):
        import unittest.mock
        con = self._mk_rows(20)
        real = zusage._percentile
        calls = []
        with unittest.mock.patch.object(zusage, "_percentile",
                                        lambda v, p: (calls.append(p), real(v, p))[1]):
            run_query(con, {"view": "percentiles", "scope": {"kind": "all_projects"},
                            "filters": {"fromMs": NOW - DAY, "toMs": NOW}})
        self.assertGreaterEqual(len(calls), 2)   # 不新写百分位函数（单一实现）


class PricingDerivedTests(HistoryBase):
    """pricingCoverage 三档占比、pricing_default_only、empty_model_group、每轮平均费。"""

    def test_pricing_coverage_tiers_and_sum_100(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "k1", "s1", model="glm-5.3", provider="zhipu", completed=NOW - 3000,
                inp=100, out=10, reas=0, cw=0, cr=0, total=110)
        add_row(con, "k2", "s1", model="zz-unknown-model-xyz", provider="ghost",
                completed=NOW - 2000, inp=30, out=3, reas=0, cw=0, cr=0, total=33)
        con.execute("CREATE TABLE message (id TEXT PRIMARY KEY)")
        env = run_query(con, {"view": "cost", "scope": {"kind": "all_projects"}})
        cov = env["meta"]["pricingCoverage"]
        self.assertEqual(cov["exactTokens"] + cov["fuzzyTokens"] + cov["defaultTokens"],
                         cov["totalTokens"])            # 三档占比求和=100%
        self.assertEqual(cov["totalTokens"], 143)
        self.assertEqual(cov["defaultGroups"], 1)
        self.assertNotIn("pricing_default_only", env["warnings"])

    def test_pricing_default_only_warning(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "k1", "s1", model="zz-unknown-model-xyz", provider="ghost",
                completed=NOW - 1000, inp=5, out=1, reas=0, cw=0, cr=0, total=6)
        env = run_query(con, {"view": "cost", "scope": {"kind": "all_projects"}})
        cov = env["meta"]["pricingCoverage"]
        self.assertEqual(cov["defaultTokens"], cov["totalTokens"])
        self.assertIn("pricing_default_only", env["warnings"])

    def test_empty_model_group_priced_and_flagged(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "k1", "s1", model="", provider="zhipu", completed=NOW - 1000,
                inp=100, out=10, reas=0, cw=0, cr=0, total=110)
        env = run_query(con, {"view": "cost", "scope": {"kind": "all_projects"}})
        self.assertIn("empty_model_group", env["warnings"])
        empty_rows = [it for it in env["items"] if it["modelId"] == ""]
        self.assertEqual(len(empty_rows), 1)         # (未命名模型) 行照常返回
        self.assertIn("costEstUsd", empty_rows[0])   # 正常计价入行，不伪造 ¥0.00
        cov = env["meta"]["pricingCoverage"]
        self.assertGreaterEqual(cov["totalTokens"], 110)   # 金额仍进合计

    def test_per_turn_avg_cost_denominator_and_omission(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "a1", "s1", turn="T1", completed=NOW - 3000, inp=1000, out=200,
                reas=50, cw=100, cr=600)
        add_row(con, "a2", "s1", turn="T2", model="deepseek-chat", provider="deepseek",
                completed=NOW - 2000, inp=800, out=120, reas=0, cw=0, cr=400)
        env = run_query(con, {"view": "overview", "scope": {"kind": "session",
                                                            "sessionId": "s1"}})
        avg = env["meta"].get("perTurnAvgCostUsd")
        self.assertIsInstance(avg, float)
        try:
            import token_pricing
            c1 = token_pricing.compute_group_cost("glm-5.3", "zhipu", 1000, 200, 600, 100)
            c2 = token_pricing.compute_group_cost("deepseek-chat", "deepseek", 800, 120, 400, 0)
            self.assertEqual(avg, round((c1 + c2) / 2, 8))   # Σ轮费 ÷ 有价轮数（分母 2）
        except ImportError:
            self.skipTest("token_pricing 不可用")

    def test_per_turn_avg_cost_omitted_without_pricing(self):
        orig = zusage._pricing
        zusage._pricing = None
        try:
            con = fresh_con()
            add_session(con, "s1")
            add_row(con, "a1", "s1", completed=NOW - 1000)
            env = run_query(con, {"view": "overview", "scope": {"kind": "session",
                                                                "sessionId": "s1"}})
            self.assertNotIn("perTurnAvgCostUsd", env["meta"])   # 价表缺失：键省略（缺失≠0）
        finally:
            zusage._pricing = orig

    def test_per_turn_avg_cost_turn_cap(self):
        con = fresh_con()
        add_session(con, "s1")
        rows = []
        for i in range(201):   # 201 轮 > 帽 200
            ts = NOW - (i + 1) * 1000
            rows.append(("tp%03d" % i, "s1", "T%03d" % i, "main_turn", "zhipu", "glm-5.3",
                         "completed", ts - 500, ts - 400, ts, 300, 100, 1, 1, 0, 0, 0, 2))
        con.executemany(
            """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
               model_id, status, started_at, first_token_at, completed_at, duration_ms,
               time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
               cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", rows)
        con.commit()
        env = run_query(con, {"view": "overview", "scope": {"kind": "session",
                                                            "sessionId": "s1"}})
        self.assertNotIn("perTurnAvgCostUsd", env["meta"])
        self.assertIn("groups_truncated", env["warnings"])


class AdditiveKeysTests(HistoryBase):
    """只加键：既有键集合不变；新视图键集合封闭。"""

    def test_existing_envelope_keys_unchanged(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "a1", "s1", completed=NOW - 1000)
        base_keys = {"v", "ok", "status", "reason", "requestId", "view", "scopeKey",
                     "meta", "asOfMs", "items", "totalCount", "warnings"}
        for view, scope in (("overview", {"kind": "session", "sessionId": "s1"}),
                            ("cost", {"kind": "all_projects"}),
                            ("trend", {"kind": "today"}),
                            ("percentiles", {"kind": "all_projects"})):
            env = run_query(con, {"view": view, "scope": scope})
            self.assertTrue(set(env) <= base_keys | {"dataTimeRange", "coverage", "nextCursor"},
                            (view, set(env) - base_keys))
        allowed_meta = {"turnId", "userMessageId", "projectKey", "perTurnAvgCostUsd",
                        "rangeTotal", "pricingCoverage", "candidateRows", "bucket",
                        "tzName", "compare", "clamped", "rateCoverage", "coversApplied",
                        # A4 条件指标（specs/stat-inspector-3.md §6/§7）：仅 percentiles 视图
                        "ratedSamples", "ttftSamples", "durationSamples",
                        "rateRequestCoverage", "ttftCoverage", "durationCoverage",
                        "intervalStats", "calendarStats"}
        for view, scope in (("overview", {"kind": "session", "sessionId": "s1"}),
                            ("cost", {"kind": "all_projects"}),
                            ("trend", {"kind": "today"}),
                            ("percentiles", {"kind": "all_projects"})):
            env = run_query(con, {"view": view, "scope": scope})
            self.assertTrue(set(env["meta"]) <= allowed_meta, (view, set(env["meta"])))

    def test_new_view_item_key_sets_closed(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "a1", "s1", completed=NOW - 1000, started=NOW - 1500, first=NOW - 1200)
        trend_keys = {"startMs", "endMs", "label", "state", "requests", "input",
                      "output", "total", "compareTotal", "compareState"}
        pct_keys = {"metric", "sampleCount", "candidateCount",
                    "p50Tps", "p95Tps", "p50Ms", "p95Ms",
                    "p10Tps", "p10Ttft", "p10Dur"}   # A4：P10 按任务契约用指标名（§6）
        env = run_query(con, {"view": "trend", "scope": {"kind": "today"}})
        for it in env["items"]:
            self.assertTrue(set(it) <= trend_keys, set(it))
        env2 = run_query(con, {"view": "percentiles", "scope": {"kind": "all_projects"}})
        for it in env2["items"]:
            self.assertTrue(set(it) <= pct_keys, set(it))
        self.assertEqual([it["metric"] for it in env2["items"]], ["tps", "ttft", "dur"])


class SQLBudgetTests(HistoryBase):
    """每视图 SQL 条数（无 N+1；元数据探测不计）。"""

    def test_trend_and_percentiles_budget(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "b1", "s1", completed=NOW - 1000)
        cc = CountingCon(con)
        run_query(cc, {"view": "trend", "scope": {"kind": "all_projects"},
                       "filters": {"fromMs": NOW - HOUR, "toMs": NOW}})
        data = [s for s in cc.sqls if "FROM model_usage" in s and "FROM sqlite_master" not in s]
        self.assertLessEqual(len(data), 2, data)   # 预检 + 行级取回
        cc2 = CountingCon(con)
        run_query(cc2, {"view": "percentiles", "scope": {"kind": "all_projects"}})
        data2 = [s for s in cc2.sqls if "FROM model_usage" in s]
        self.assertEqual(len(data2), 2, data2)     # count + 行级取回（9 列）
        self.assertIn("count(*)", data2[0])

    def test_overview_budget_seven_with_turn_costs(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "a1", "s1", completed=NOW - 1000)
        cc = CountingCon(con)
        run_query(cc, {"view": "overview", "scope": {"kind": "session", "sessionId": "s1"}})
        data = [s for s in cc.sqls if "FROM sqlite_master" not in s]
        self.assertLessEqual(len(data), 7, data)   # DEC-13⑤：预算 6→7


class LatencyTests(HistoryBase):
    """ud_perf 同款 10 万行夹具：trend / percentiles 页延迟基线（记录，<2s 门）。"""

    @classmethod
    def setUpClass(cls):
        cls.con = sqlite3.connect(":memory:")
        cls.con.executescript(_SCHEMA)
        add_session(cls.con, "big")
        models = [("glm-5.3", "zhipu"), ("glm-flash", "zhipu"), ("deepseek-chat", "deepseek"),
                  ("kimi-k2", "moonshot"), ("qwen-max", "aliyun")]
        base = NOW - 90 * DAY
        step = 90 * DAY // 100000   # ≈77.8s/行：10 万行铺满 90 天（ud_perf 同款分布）
        rows = []
        for i in range(100000):
            m, pv = models[i % len(models)]
            ts = base + i * step
            rows.append(("L%07d" % i, "big", "bt%04d" % (i // 100),
                         "main_turn" if i % 5 else "subagent", pv, m, "completed",
                         ts - 800, ts - 500, ts, 700, 400, 300, 60, 10, 20, 50, 360))
        cls.con.executemany(
            """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
               model_id, status, started_at, first_token_at, completed_at, duration_ms,
               time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
               cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", rows)
        cls.con.commit()

    @classmethod
    def tearDownClass(cls):
        cls.con.close()

    def test_trend_percentiles_latency_100k(self):
        zusage._UD_FULLSCAN_WARNED[0] = True   # 已有专项断言，屏蔽干扰
        d15 = NOW - 15 * DAY   # 90 天候选 ~10 万行 > 帽 20000（规格行为 unavailable/sample_capped），
        cases = [              # 延迟基线用帽内 15 天窗（≈1.7 万行）实测
            ("trend_15d_day", {"view": "trend", "scope": {"kind": "all_projects"},
                               "filters": {"fromMs": d15, "toMs": NOW}}),
            ("trend_today_hour", {"view": "trend", "scope": {"kind": "all_projects"},
                                  "filters": {"fromMs": zusage._ud_local_midnight_ms(NOW),
                                              "toMs": NOW}}),
            ("percentiles_15d", {"view": "percentiles", "scope": {"kind": "all_projects"},
                                 "filters": {"fromMs": d15, "toMs": NOW}}),
        ]
        timings = {}
        for name, body in cases:
            ts = []
            for _ in range(3):
                t0 = time.perf_counter()
                env = run_query(self.con, body)
                ts.append(time.perf_counter() - t0)
                self.assertEqual(env["ok"], True, (name, env.get("reason")))
            ts.sort()
            timings[name] = {"p50": round(ts[1] * 1000, 1), "p95": round(ts[-1] * 1000, 1)}
            self.assertLess(ts[-1], 2.0, "%s p95 %.3fs 超 2s 目标" % (name, ts[-1]))
        plan = self.con.execute(
            "EXPLAIN QUERY PLAN SELECT completed_at, computed_total_tokens FROM model_usage"
            " WHERE status='completed' AND completed_at>=? AND completed_at<?",
            (d15, NOW)).fetchall()
        print("[usage-detail-history EXPLAIN rows-fetch] %s" % [r[-1] for r in plan])
        print("[usage-detail-history latency p50/p95 @100k] " + json.dumps(timings))


class WindowsCrtTrendBoundaryTests(HistoryBase):
    """WDA-59：trend 在 epoch 0（含真实行走到 cap=max(0, end-366d) 与本地日零点）与公元 3000 年上界外不触发 Windows CRT OSError(22)。"""

    def test_trend_epoch_zero_and_upper_bound_safe(self):
        con = fresh_con()
        add_session(con, "s1")
        # 在 epoch 0 附近插入一行，且窗口跨度 >48h 但 <366d，迫使走到 cap = max(0, end - _UD_RANGE_MAX_MS)
        add_row(con, "e0", "s1", completed=100_000, started=99_000, first=99_500)
        con.commit()
        env0 = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                               "filters": {"fromMs": 1, "toMs": 10 * DAY}})
        self.assertEqual(env0["ok"], True, env0)
        self.assertIn(env0["status"], ("ready", "partial"), env0)
        # 超过公元 3000 年安全上界直接回 bad_request，不触发 CRT OverflowError/OSError
        env_hi = run_query(con, {"view": "trend", "scope": {"kind": "all_projects"},
                                 "filters": {"fromMs": 32503680000001,
                                             "toMs": 32503680000001 + HOUR}})
        self.assertEqual((env_hi["ok"], env_hi["status"], env_hi["reason"]),
                         (False, "unavailable", "bad_request"), env_hi)


if __name__ == "__main__":
    unittest.main()
