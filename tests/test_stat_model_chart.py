# -*- coding: utf-8 -*-
"""图表聚合使用隔离数据，不访问用户数据库。"""
import time
import unittest
import os
import sqlite3
from unittest.mock import patch

import zusage
from tests.test_usage_detail import _SCHEMA, fresh_con, add_session, add_row, add_turn, run_query, NOW


class ChartAggregateTests(unittest.TestCase):
    def row(self, **overrides):
        end = int(time.time() * 1000) - 10000
        row = {"model_id": "model-a", "provider_id": "vendor", "agent": "agent-a",
               "query_source": "main_turn", "started_at": end - 3000,
               "first_token_at": end - 2000, "completed_at": end,
               "time_to_first_token_ms": 1000, "input_tokens": 100,
               "output_tokens": 50, "reasoning_tokens": 0,
               "cache_read_input_tokens": 40, "cache_creation_input_tokens": 0,
               "computed_total_tokens": 150}
        row.update(overrides)
        return row

    def test_groups_keep_additive_rate_and_latency_samples(self):
        rows = [self.row(), self.row(time_to_first_token_ms=2000),
                self.row(model_id="model-b", time_to_first_token_ms=None)]
        items = zusage._ud_chart_aggregate(rows, frozenset(), "day")
        self.assertEqual(len(items), 2)
        a = next(x for x in items if x["modelId"] == "model-a")
        self.assertEqual((a["total"], a["requests"], a["cacheRead"]), (300, 2, 80))
        self.assertEqual((a["ttftSumMs"], a["ttftSamples"]), (3000, 2))
        self.assertGreater(a["ratedGenMs"], 0)
        self.assertEqual(a["ratedOutput"], 100)
        b = next(x for x in items if x["modelId"] == "model-b")
        self.assertEqual(b["ttftSamples"], 0)

    def test_different_provider_agent_and_limit_are_not_silently_merged(self):
        rows = [self.row(), self.row(provider_id="other"), self.row(agent="other")]
        self.assertEqual(len(zusage._ud_chart_aggregate(rows, frozenset(), "day")), 3)
        self.assertIsNone(zusage._ud_chart_aggregate(rows, frozenset(), "day", max_groups=2))

    def test_model_key_uses_same_python_lower_identity_as_grouping(self):
        end = int(time.time() * 1000) - 10000
        names = ("gpt-6", "GPT-6", "İSTANBUL", "i\u0307stanbul", "ΟΣ", "ος", "οσ")
        rows = [self.row(model_id=name, completed_at=end) for name in names]
        items = zusage._ud_chart_aggregate(rows, frozenset(), "day")
        by_key = {item["modelKey"]: item for item in items}
        self.assertEqual(set(by_key), {"gpt-6", "i\u0307stanbul", "ος", "οσ"})
        self.assertEqual(by_key["gpt-6"]["modelId"], "GPT-6")
        self.assertEqual(by_key["gpt-6"]["requests"], 2)
        self.assertEqual(by_key["i\u0307stanbul"]["requests"], 2)
        self.assertEqual(by_key["ος"]["requests"], 2)
        self.assertEqual(by_key["οσ"]["requests"], 1)

    def test_non_main_or_invalid_rate_is_not_fabricated(self):
        rows = [self.row(query_source="compact", time_to_first_token_ms=-1),
                self.row(output_tokens=0, time_to_first_token_ms=None)]
        # stat-inspector-3 §6：source 为独立分组维度（合法契约变更），
        # compact 与 main_turn 不再并入同组；无效样本仍不冒充速率。
        items = zusage._ud_chart_aggregate(rows, frozenset(), "day")
        self.assertEqual(len(items), 2)
        self.assertEqual(sum(x["requests"] for x in items), 2)
        self.assertEqual([x["ratedOutput"] for x in items], [0, 0])
        self.assertEqual([x["ratedGenMs"] for x in items], [0, 0])
        self.assertEqual(sum(x["ttftSamples"] for x in items), 0)

    def test_missing_usage_is_not_misrepresented_as_zero(self):
        item = zusage._ud_chart_aggregate([self.row(computed_total_tokens=None,
                                                     cache_read_input_tokens=None)], frozenset(), "day")[0]
        self.assertFalse(item["tokensKnown"])
        self.assertFalse(item["cacheKnown"])
        self.assertNotIn("costEstUsd", item)

    @unittest.skipUnless(hasattr(time, "tzset"), "需要系统时区切换支持")
    def test_day_and_hour_buckets_follow_dst_boundaries(self):
        previous = os.environ.get("TZ")
        self.addCleanup(self._restore_timezone, previous)
        os.environ["TZ"] = "America/New_York"
        time.tzset()

        def timestamp(year, month, day, hour, minute, is_dst=-1):
            return int(time.mktime((year, month, day, hour, minute, 0, 0, 0, is_dst)) * 1000)

        # 夏令时开始当天只有 23 小时：翌日必须归到新的本地自然日。
        spring = [self.row(completed_at=timestamp(2024, 3, 10, 1, 30)),
                  self.row(completed_at=timestamp(2024, 3, 10, 23, 30)),
                  self.row(completed_at=timestamp(2024, 3, 11, 0, 30))]
        days = zusage._ud_chart_aggregate(spring, frozenset(), "day")
        self.assertEqual([x["requests"] for x in days], [2, 1])
        self.assertEqual(days[1]["bucketStartMs"] - days[0]["bucketStartMs"], 23 * 3600000)

        # 秋季拨钟时 01:30 出现两次，小时桶必须区分两个真实小时。
        fall = [self.row(completed_at=timestamp(2024, 11, 3, 1, 30, 1)),
                self.row(completed_at=timestamp(2024, 11, 3, 1, 30, 0))]
        hours = zusage._ud_chart_aggregate(fall, frozenset(), "hour")
        self.assertEqual([x["requests"] for x in hours], [1, 1])
        self.assertEqual(hours[1]["bucketStartMs"] - hours[0]["bucketStartMs"], 3600000)
        self.assertEqual(hours[0]["bucketEndMs"], hours[1]["bucketStartMs"])
        autumn_day = zusage._ud_chart_aggregate(fall, frozenset(), "day")[0]
        self.assertEqual(autumn_day["bucketEndMs"] - autumn_day["bucketStartMs"], 25 * 3600000)

        os.environ["TZ"] = "Australia/Lord_Howe"
        time.tzset()
        half_hour = [self.row(completed_at=timestamp(2024, 4, 7, 1, 45, 1)),
                     self.row(completed_at=timestamp(2024, 4, 7, 1, 45, 0))]
        hours = zusage._ud_chart_aggregate(half_hour, frozenset(), "hour")
        self.assertEqual(len(hours), 2)
        self.assertEqual(hours[0]["bucketEndMs"], hours[1]["bucketStartMs"])
        self.assertEqual(hours[1]["bucketEndMs"] - hours[1]["bucketStartMs"], 1800000)

    @unittest.skipUnless(hasattr(time, "tzset"), "需要系统时区切换支持")
    def test_epoch_buckets_never_probe_negative_seconds_and_mark_clipped(self):
        previous = os.environ.get("TZ")
        self.addCleanup(self._restore_timezone, previous)
        real_localtime = time.localtime
        real_mktime = time.mktime

        def windows_localtime(second=None):
            if second is not None and second < 0:
                raise OSError(22, "Windows CRT rejects negative seconds")
            return real_localtime(second) if second is not None else real_localtime()

        def windows_mktime(value):
            second = real_mktime(value)
            if second < 0:
                raise OSError(22, "Windows CRT rejects negative seconds")
            return second

        with patch.object(time, "localtime", side_effect=windows_localtime), \
                patch.object(time, "mktime", side_effect=windows_mktime):
            os.environ["TZ"] = "UTC"
            time.tzset()
            hour = zusage._ud_chart_aggregate([self.row(completed_at=60000)], frozenset(), "hour")[0]
            self.assertEqual((hour["bucketStartMs"], hour["bucketEndMs"]), (0, 3600000))
            self.assertTrue(hour["bucketClipped"])
            self.assertFalse(hour["bucketDrillable"])

            os.environ["TZ"] = "Asia/Shanghai"
            time.tzset()
            day = zusage._ud_chart_aggregate([self.row(completed_at=60000)], frozenset(), "day")[0]
            self.assertEqual((day["bucketStartMs"], day["bucketEndMs"]), (0, 16 * 3600000))
            self.assertTrue(day["bucketClipped"])
            self.assertFalse(day["bucketDrillable"])

            con = fresh_con()
            self.addCleanup(con.close)
            add_session(con, "s1")
            add_row(con, "one", "s1", completed=60000)
            with patch.object(time, "time", return_value=120), patch.object(zusage, "_pricing", None):
                result = run_query(con, {"view": "chart", "scope": {"kind": "today"}})
                add_row(con, "zero", "s1", completed=0)
                partial = run_query(con, {"view": "chart", "scope": {"kind": "today"}})
                add_row(con, "negative", "s1", completed=-1)
                unsupported = run_query(con, {"view": "chart", "scope": {"kind": "today"}})
            self.assertEqual(result["status"], "ready")
            self.assertEqual(result["meta"]["windowStartMs"], 0)
            self.assertEqual(result["items"][0]["bucketStartMs"], 0)
            self.assertEqual(partial["status"], "partial")
            self.assertFalse(partial["meta"]["costAvailable"])
            self.assertEqual(sum(item["requests"] for item in partial["items"]), 1)
            self.assertEqual((unsupported["status"], unsupported["reason"]), ("unavailable", "scope_unsupported"))

    @unittest.skipUnless(hasattr(time, "tzset"), "需要系统时区切换支持")
    def test_unrepresentable_upper_boundary_is_unavailable_not_fake_bucket(self):
        previous = os.environ.get("TZ")
        self.addCleanup(self._restore_timezone, previous)
        os.environ["TZ"] = "UTC"
        time.tzset()
        real_localtime = time.localtime
        noon = int(time.mktime((2024, 1, 1, 12, 30, 0, 0, 0, -1)))
        hour_end = noon + 1800

        def limited_localtime(limit):
            def convert(second=None):
                if second is not None and second > limit:
                    raise OSError(22, "localtime upper bound")
                return real_localtime(second) if second is not None else real_localtime()
            return convert

        with patch.object(time, "localtime", side_effect=limited_localtime(hour_end)):
            item = zusage._ud_chart_aggregate([self.row(completed_at=noon * 1000)], frozenset(), "hour")[0]
            self.assertEqual(item["bucketEndMs"], hour_end * 1000)

        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_turn(con, "s1", "t1", noon * 1000)
        add_row(con, "one", "s1", completed=noon * 1000)
        with patch.object(time, "localtime", side_effect=limited_localtime(noon + 10)):
            result = run_query(con, {"view": "chart", "scope": {"kind": "turn", "sessionId": "s1", "chartTurnId": "t1"}})
        self.assertEqual((result["status"], result["reason"]), ("unavailable", "scope_unsupported"))
        self.assertEqual(result["items"], [])

    def test_chart_query_rejects_clock_outside_mainline_limit_without_changing_detail(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1", directory="/project", project_id="p1")
        add_turn(con, "s1", "t1", NOW - 5000)
        add_row(con, "one", "s1", completed=NOW - 5000)
        scopes = ({"kind": "turn", "sessionId": "s1", "chartTurnId": "t1"},
                  {"kind": "session", "sessionId": "s1"}, {"kind": "today"},
                  {"kind": "project", "projectId": "p1", "directory": "/project"},
                  {"kind": "all_projects"})
        with patch.object(zusage, "_pricing", None):
            for ms in (0, zusage._UD_MS_MAX, zusage._UD_MS_MAX + 5000):
                with patch.object(time, "time", return_value=ms / 1000):
                    for scope in scopes:
                        result = run_query(con, {"view": "chart", "scope": scope})
                        self.assertEqual((result["status"], result["reason"]), ("unavailable", "scope_unsupported"))
                        self.assertTrue(result["meta"]["chartTimeUnavailable"])
                        self.assertEqual(result["items"], [])
            with patch.object(time, "time", return_value=(zusage._UD_MS_MAX - 1) / 1000):
                result = run_query(con, {"view": "chart", "scope": scopes[1]})
                self.assertEqual(result["status"], "ready")
                self.assertEqual(result["meta"]["windowEndMs"], zusage._UD_MS_MAX - 1)
            with patch.object(time, "time", return_value=(zusage._UD_MS_MAX + 5000) / 1000):
                ordinary = run_query(con, {"view": "requests", "scope": scopes[1]})
                self.assertEqual(ordinary["status"], "ready")
                self.assertEqual([row["id"] for row in ordinary["items"]], ["one"])

    @staticmethod
    def _restore_timezone(previous):
        if previous is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = previous
        time.tzset()

    def test_query_resolves_turn_and_excludes_other_scopes(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_session(con, "s2", directory="/other")
        add_turn(con, "s1", "t1", NOW - 5000)
        add_row(con, "r1", "s1", turn="t1", completed=NOW - 5000)
        add_row(con, "r2", "s2", turn="t2", completed=NOW - 4000)
        result = run_query(con, {"view": "chart", "scope": {"kind": "turn", "sessionId": "s1", "chartTurnId": "t1"}})
        self.assertEqual(result["status"], "ready")
        self.assertEqual(result["meta"]["turnId"], "t1")
        self.assertEqual(sum(x["requests"] for x in result["items"]), 1)
        self.assertLessEqual(result["meta"]["windowStartMs"], NOW - 5000)
        self.assertGreater(result["meta"]["windowEndMs"], NOW - 5000)
        self.assertFalse(result["meta"]["agentAvailable"])
        self.assertFalse(result["meta"]["trafficAvailable"])

    def test_turn_chart_requires_actual_identity_even_when_times_collide(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "one", "s1", turn="t1", completed=NOW - 5000)
        missing = run_query(con, {"view": "chart", "scope": {"kind": "turn", "sessionId": "s1"}})
        foreign = run_query(con, {"view": "chart", "scope": {"kind": "turn", "sessionId": "s1", "chartTurnId": "other"}})
        self.assertEqual(missing["reason"], "bad_request")
        self.assertEqual(foreign["reason"], "scope_unknown")
        add_row(con, "two", "s1", turn="t2", completed=NOW - 5000)
        pinned = run_query(con, {"view": "chart", "scope": {"kind": "turn", "sessionId": "s1", "chartTurnId": "t1"}})
        self.assertEqual(pinned["meta"]["turnId"], "t1")
        self.assertEqual(sum(row["requests"] for row in pinned["items"]), 1)

    def test_bucket_and_ranking_drill_down_cover_fractional_rows_across_pages(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        first = NOW - 90000 + 0.25
        for i in range(23):
            add_row(con, "r%02d" % i, "s1", completed=first + i / 10)
        scope = {"kind": "session", "sessionId": "s1"}
        with patch.object(zusage, "_pricing", None):
            chart = run_query(con, {"view": "chart", "scope": scope})
            self.assertEqual(chart["status"], "ready")
            self.assertEqual(sum(item["requests"] for item in chart["items"]), 23)

            def page_ids(filters):
                req = {"view": "requests", "scope": scope, "filters": filters, "limit": 20}
                page = run_query(con, req)
                self.assertEqual(page["totalCount"], 23)
                ids = [item["id"] for item in page["items"]]
                self.assertIsNotNone(page.get("nextCursor"))
                req["cursor"] = page["nextCursor"]
                ids.extend(item["id"] for item in run_query(con, req)["items"])
                return set(ids)

            expected = {"r%02d" % i for i in range(23)}
            item = chart["items"][0]
            self.assertTrue(item["bucketDrillable"])
            self.assertEqual(page_ids({"chartRange": True, "fromMs": item["bucketStartMs"],
                                       "toMs": min(item["bucketEndMs"], chart["meta"]["windowEndMs"])}), expected)
            self.assertEqual(page_ids({"chartRange": True, "model": item["modelId"],
                                       "fromMs": int(chart["coverage"]["firstMs"]),
                                       "toMs": chart["meta"]["windowEndMs"]}), expected)

    def test_ttft_uses_main_turn_samples_only(self):
        rows = [self.row(time_to_first_token_ms=1000),
                self.row(query_source="compact", time_to_first_token_ms=9000)]
        # stat-inspector-3 §6：source 为独立分组维度（合法契约变更），逐组断言
        # main_turn 口径不变：非 main_turn 的 ttft 样本不并入主桶。
        items = zusage._ud_chart_aggregate(rows, frozenset(), "day")
        main = next(x for x in items if x["sourceKey"] == "main_turn")
        self.assertEqual((main["ttftSumMs"], main["ttftSamples"]), (1000, 1))
        compact = next(x for x in items if x["sourceKey"] == "compact")
        self.assertEqual((compact["ttftSumMs"], compact["ttftSamples"]), (0, 0))
        all_items = zusage._ud_chart_aggregate(rows, frozenset(), "day", ttft_all=True)
        self.assertEqual(sorted((x["sourceKey"], x["ttftSumMs"], x["ttftSamples"]) for x in all_items),
                         [("compact", 9000, 1), ("main_turn", 1000, 1)])

    def test_child_turn_speed_uses_original_child_sources_but_session_does_not(self):
        con = fresh_con()
        self.addCleanup(con.close)
        for sid, parent in (("child", "parent"), ("sess_subagent_orphan", None), ("main", None)):
            add_session(con, sid, parent_id=parent)
            add_turn(con, sid, "t1", NOW - 1000)
            for source, output in ((None, 100), ("main_turn", 200), ("subagent", 300),
                                   ("workflow_child", 400), ("compact", 500)):
                add_row(con, sid + "-" + str(source), sid, turn="t1", source=source,
                        started=NOW - 5000, first=NOW - 3000, completed=NOW - 1000,
                        out=output, reas=0)
        for sid, expected in (("child", 800), ("sess_subagent_orphan", 800), ("main", 300)):
            with self.subTest(sid=sid):
                turn = run_query(con, {"view": "chart", "scope": {
                    "kind": "turn", "sessionId": sid, "chartTurnId": "t1"}})
                session = run_query(con, {"view": "chart", "scope": {"kind": "session", "sessionId": sid}})
                self.assertEqual(sum(item["ratedOutput"] for item in turn["items"]), expected)
                self.assertEqual(sum(item["ratedOutput"] for item in session["items"]), 300)
                self.assertEqual(sum(item["ttftSamples"] for item in turn["items"]), 2)

    def test_project_chart_uses_full_history_not_default_week(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "old", "s1", completed=NOW - 30 * 86400000)
        result = run_query(con, {"view": "chart", "scope": {"kind": "project", "directory": "/proj", "projectId": "proj"}})
        self.assertEqual(result["status"], "ready")
        self.assertEqual(sum(x["requests"] for x in result["items"]), 1)

    def test_project_all_projects_and_empty_have_distinct_scopes(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "a", directory="/proj", project_id="p1")
        add_session(con, "child", directory="/proj", project_id="p1", parent_id="a")
        add_session(con, "b", directory="/other", project_id="p2")
        add_session(con, "collision", directory="/proj", project_id="p4")
        add_session(con, "empty", directory="/empty", project_id="p3")
        add_row(con, "a1", "a", completed=NOW - 9000)
        add_row(con, "c1", "child", completed=NOW - 8000)
        add_row(con, "b1", "b", completed=NOW - 7000)
        add_row(con, "d1", "collision", completed=NOW - 6000)
        project = run_query(con, {"view": "chart", "scope": {"kind": "project", "directory": "/proj", "projectId": "p1"}})
        all_projects = run_query(con, {"view": "chart", "scope": {"kind": "all_projects"}})
        empty = run_query(con, {"view": "chart", "scope": {"kind": "session", "sessionId": "empty"}})
        self.assertEqual(sum(x["requests"] for x in project["items"]), 2)
        self.assertEqual(sum(x["requests"] for x in all_projects["items"]), 4)
        self.assertEqual((empty["status"], empty["items"]), ("empty", []))

    def test_unplaceable_completed_rows_make_full_scopes_partial_and_hide_cost(self):
        for invalid_time in (None, 0, "not-a-time", NOW + 1000):
            with self.subTest(invalid_time=invalid_time):
                con = fresh_con()
                try:
                    add_session(con, "s1")
                    add_turn(con, "s1", "t1", NOW - 2000)
                    add_row(con, "ok", "s1", turn="t1", completed=NOW - 2000)
                    add_row(con, "missing", "s1", turn="t1", completed=invalid_time)
                    scopes = ({"kind": "turn", "sessionId": "s1", "chartTurnId": "t1"},
                              {"kind": "session", "sessionId": "s1"},
                              {"kind": "project", "directory": "/proj", "projectId": "proj"},
                              {"kind": "all_projects"})
                    with patch.object(zusage.time, "time", return_value=NOW / 1000):
                        for scope in scopes:
                            result = run_query(con, {"view": "chart", "scope": scope})
                            self.assertEqual(result["status"], "partial", scope)
                            self.assertIn("partial_sessions", result["warnings"])
                            self.assertEqual(result["meta"]["costReason"], "missing_data")
                            self.assertFalse(result["meta"]["costAvailable"])
                            self.assertTrue(all("costEstUsd" not in row for row in result["items"]))
                finally:
                    con.close()

    def test_today_partial_only_when_missing_row_belongs_to_original_day(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        local = time.localtime(NOW / 1000)
        start = int(time.mktime((local.tm_year, local.tm_mon, local.tm_mday, 0, 0, 0, 0, 0, -1))) * 1000
        end = int(time.mktime((local.tm_year, local.tm_mon, local.tm_mday + 1, 0, 0, 0, 0, 0, -1))) * 1000
        add_row(con, "valid", "s1", completed=NOW - 1)
        add_row(con, "null", "s1", completed=None)
        add_row(con, "yesterday", "s1", completed=start - 1)
        add_row(con, "tomorrow", "s1", completed=end + 1)
        with patch.object(zusage.time, "time", return_value=NOW / 1000):
            result = run_query(con, {"view": "chart", "scope": {"kind": "today"}})
            self.assertEqual(result["status"], "ready")
            self.assertTrue(result["meta"]["costAvailable"])
            add_row(con, "today_future", "s1", completed=NOW + 1)
            result = run_query(con, {"view": "chart", "scope": {"kind": "today"}})
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["meta"]["costReason"], "missing_data")

    def test_only_unplaceable_rows_are_partial_not_empty(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "missing", "s1", completed=None)
        result = run_query(con, {"view": "chart", "scope": {"kind": "session", "sessionId": "s1"}})
        self.assertEqual((result["status"], result["items"]), ("partial", []))
        self.assertEqual(result["meta"]["costReason"], "missing_data")

    def test_chart_marks_approximate_pricing(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "r1", "s1", completed=NOW - 5000)
        original = zusage._ud_group_cost
        def fuzzy(*args):
            result = original(*args)
            result["tier"] = "default"
            return result
        with patch.object(zusage, "_ud_group_cost", side_effect=fuzzy):
            result = run_query(con, {"view": "chart", "scope": {"kind": "session", "sessionId": "s1"}})
        self.assertIn("cost_fuzzy", result["warnings"])

    def test_chart_100k_rows_are_counted_without_truncation(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        con.executemany("""INSERT INTO model_usage
            (id,session_id,turn_id,query_source,provider_id,model_id,status,completed_at,
             input_tokens,output_tokens,cache_read_input_tokens,cache_creation_input_tokens,computed_total_tokens)
            VALUES (?, 's1', 't1', 'main_turn', 'p', ?, 'completed', ?, 10, 5, 2, 0, 15)""",
            ((str(i), "m" + str(i % 2), NOW - 1 - i % 10000) for i in range(100000)))
        start = time.monotonic()
        result = run_query(con, {"view": "chart", "scope": {"kind": "session", "sessionId": "s1"}})
        elapsed = time.monotonic() - start
        self.assertEqual(result["status"], "ready")
        self.assertEqual(sum(x["requests"] for x in result["items"]), 100000)
        self.assertEqual(sum(x["total"] for x in result["items"]), 1500000)
        self.assertLess(elapsed, 20, "隔离查询超过主桥 20 秒时限")

    def test_limit_refuses_partial_data_and_filter_is_not_ignored(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        for i in range(4):
            add_row(con, str(i), "s1", completed=NOW - 5000 + i)
        req = {"view": "chart", "scope": {"kind": "session", "sessionId": "s1"}}
        with patch.object(zusage, "_UD_CHART_MAX_ROWS", 3):
            result = run_query(con, req)
        self.assertEqual(result["status"], "unavailable")
        self.assertEqual(result["reason"], "sample_capped")
        self.assertEqual(result["items"], [])
        result = run_query(con, dict(req, filters={"model": "glm"}))
        self.assertEqual(result["reason"], "bad_request")

    def test_request_drilldown_exact_identity_and_scoped_time(self):
        con = fresh_con()
        self.addCleanup(con.close)
        con.execute("ALTER TABLE model_usage ADD COLUMN agent TEXT")
        add_session(con, "s1")
        add_row(con, "match", "s1", model="m", provider="p", completed=NOW - 4000)
        add_row(con, "other_provider", "s1", model="m", provider="q", completed=NOW - 4000)
        add_row(con, "other_time", "s1", model="m", provider="p", completed=NOW - 8000)
        con.execute("UPDATE model_usage SET agent='worker' WHERE id IN ('match','other_provider','other_time')")
        result = run_query(con, {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"},
                                 "filters": {"model": "m", "provider": "p", "agent": "worker",
                                             "fromMs": NOW - 5000, "toMs": NOW - 3000, "chartRange": True}})
        self.assertEqual(result["status"], "ready")
        self.assertEqual([row["id"] for row in result["items"]], ["match"])

    def test_chart_model_group_and_drilldown_use_python_unicode_lower(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "upper", "s1", model="ÄLM", provider="Vendor", completed=NOW - 4000)
        add_row(con, "lower", "s1", model="älm", provider="Vendor", completed=NOW - 4000)
        add_row(con, "different_provider", "s1", model="älm", provider="vendor", completed=NOW - 4000)
        add_row(con, "different_model", "s1", model="ALM", provider="Vendor", completed=NOW - 4000)
        scope = {"kind": "session", "sessionId": "s1"}
        chart = run_query(con, {"view": "chart", "scope": scope})
        same = [row for row in chart["items"] if row["modelId"] == "ÄLM"]
        self.assertEqual(sum(row["requests"] for row in same), 3)
        self.assertEqual({row["providerId"] for row in same}, {"Vendor", "vendor"})
        self.assertEqual({row["modelKey"] for row in same}, {"älm"})
        filters = {"model": "ÄLM", "provider": "Vendor", "fromMs": NOW - 5000, "toMs": NOW - 3000}
        exact = run_query(con, {"view": "requests", "scope": scope, "filters": dict(filters, chartRange=True)})
        ordinary = run_query(con, {"view": "requests", "scope": scope, "filters": filters})
        self.assertEqual({row["id"] for row in exact["items"]}, {"upper", "lower"})
        self.assertEqual([row["id"] for row in ordinary["items"]], ["upper"])

    def test_chart_identity_filters_ignore_column_collation_without_changing_ordinary_detail(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        schema = _SCHEMA.replace("provider_id TEXT, model_id TEXT", "provider_id TEXT COLLATE NOCASE, model_id TEXT COLLATE NOCASE")
        con.executescript(schema)
        con.execute("ALTER TABLE model_usage ADD COLUMN agent TEXT COLLATE NOCASE")
        add_session(con, "s1")
        for rid, model, provider, agent in (("one", "ÄLM", "Vendor", "Worker"),
                                            ("two", "älm", "Vendor", "worker"),
                                            ("three", "älm", "vendor", "Worker"),
                                            ("four", "ALM", "Vendor", "Worker")):
            add_row(con, rid, "s1", model=model, provider=provider, completed=NOW - 4000)
            con.execute("UPDATE model_usage SET agent=? WHERE id=?", (agent, rid))
        scope = {"kind": "session", "sessionId": "s1"}
        window = {"fromMs": NOW - 5000, "toMs": NOW - 3000}
        chart = run_query(con, {"view": "chart", "scope": scope})
        self.assertEqual(len(chart["items"]), 4)

        def ids(filters, chart_range):
            req = {"view": "requests", "scope": scope, "filters": dict(window, **filters)}
            if chart_range:
                req["filters"]["chartRange"] = True
            return {row["id"] for row in run_query(con, req)["items"]}

        self.assertEqual(ids({"agent": "Worker"}, True), {"one", "three", "four"})
        self.assertEqual(ids({"agent": "Worker"}, False), {"one", "two", "three", "four"})
        self.assertEqual(ids({"provider": "Vendor"}, True), {"one", "two", "four"})
        self.assertEqual(ids({"provider": "Vendor"}, False), {"one", "two", "three", "four"})
        self.assertEqual(ids({"model": "ÄLM"}, True), {"one", "two", "three"})
        self.assertEqual(ids({"model": "ÄLM", "provider": "Vendor", "agent": "Worker"}, True), {"one"})

    def test_chart_model_key_stays_stable_when_display_name_changes(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "lower", "s1", model="gpt-6", completed=NOW - 5000)
        scope = {"kind": "session", "sessionId": "s1"}
        before = run_query(con, {"view": "chart", "scope": scope})
        self.assertEqual([(item["modelId"], item["modelKey"], item["requests"])
                          for item in before["items"]], [("gpt-6", "gpt-6", 1)])
        add_row(con, "upper", "s1", model="GPT-6", completed=NOW - 4000)
        after = run_query(con, {"view": "chart", "scope": scope})
        self.assertEqual({item["modelId"] for item in after["items"]}, {"GPT-6"})
        self.assertEqual({item["modelKey"] for item in after["items"]}, {"gpt-6"})
        self.assertEqual(sum(item["requests"] for item in after["items"]), 2)

    def test_chart_unicode_model_drilldown_pages_without_merging_other_identities(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        for i in range(25):
            add_row(con, "m%02d" % i, "s1", model="ÄLM" if i % 2 else "älm",
                    provider="Vendor", completed=NOW - 3000 + i)
        add_row(con, "foreign", "s1", model="ALM", provider="Vendor", completed=NOW - 2990)
        req = {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"}, "limit": 20,
               "filters": {"model": "ÄLM", "provider": "Vendor", "chartRange": True,
                           "fromMs": NOW - 5000, "toMs": NOW - 1000}}
        first = run_query(con, req)
        self.assertEqual(len(first["items"]), 20)
        self.assertIsNotNone(first["nextCursor"])
        second = run_query(con, dict(req, cursor=first["nextCursor"]))
        ids = [row["id"] for row in first["items"] + second["items"]]
        self.assertEqual(set(ids), {"m%02d" % i for i in range(25)})
        self.assertEqual(len(ids), 25)

    def test_chart_unicode_filter_fails_closed_when_connection_cannot_register_function(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")

        class NoFunctions:
            def execute(self, sql, params=()):
                return con.execute(sql, params)

        result = run_query(NoFunctions(), {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"},
                                           "filters": {"model": "ÄLM", "chartRange": True}})
        self.assertEqual(result["reason"], "scope_unsupported")
        self.assertEqual(result["items"], [])

    def test_project_chart_unicode_directory_matches_snapshot_beyond_200_sessions(self):
        con = fresh_con()
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        for i in range(201):
            sid = "s%03d" % i
            add_session(con, sid, directory="/ÄPROJ/", project_id="p1")
            add_row(con, "r%03d" % i, sid, completed=NOW - 4000)
        add_session(con, "foreign", directory="/ÄPROJ", project_id="p2")
        add_row(con, "foreign_row", "foreign", completed=NOW - 4000)
        add_session(con, "sess_subagent_orphan", directory="/ÄPROJ", project_id="p1")
        add_row(con, "orphan_row", "sess_subagent_orphan", completed=NOW - 4000)
        add_session(con, "child", directory="/different", project_id="different", parent_id="s000")
        add_row(con, "child_row", "child", completed=NOW - 4000)
        scope = {"kind": "project", "directory": "/äproj", "projectId": "p1"}
        chart = run_query(con, {"view": "chart", "scope": scope})
        self.assertEqual(chart["status"], "ready")
        self.assertEqual(sum(row["requests"] for row in chart["items"]), 202)
        self.assertEqual(zusage._project_usage(con, "s000")["requests"], 202)
        detail = run_query(con, {"view": "requests", "scope": scope, "limit": 100,
                                 "filters": {"chartRange": True, "fromMs": NOW - 5000, "toMs": NOW - 1000}})
        ids = set()
        while True:
            ids.update(row["id"] for row in detail["items"])
            if not detail["nextCursor"]:
                break
            detail = run_query(con, {"view": "requests", "scope": scope, "limit": 100,
                                     "filters": {"chartRange": True, "fromMs": NOW - 5000, "toMs": NOW - 1000},
                                     "cursor": detail["nextCursor"]})
        self.assertEqual(len(ids), 202)
        self.assertNotIn("foreign_row", ids)
        self.assertNotIn("orphan_row", ids)
        self.assertIn("child_row", ids)
        missing = run_query(con, {"view": "chart", "scope": {"kind": "project", "directory": "/äproj"}})
        self.assertEqual(missing["reason"], "bad_request")

    def test_chart_project_exact_scope_survives_all_detail_views_and_pagination(self):
        con = fresh_con()
        self.addCleanup(con.close)
        directory = " /Ärepo 😀 "
        for i in range(201):
            sid = "s%03d" % i
            add_session(con, sid, directory=directory, project_id="p1")
            add_row(con, "r%03d" % i, sid, completed=NOW - 4000)
        add_session(con, "child", directory="/other", project_id="other", parent_id="s000")
        add_row(con, "child_row", "child", completed=NOW - 4000)
        add_session(con, "trimmed", directory=directory.strip(), project_id="p1")
        add_row(con, "trimmed_row", "trimmed", completed=NOW - 4000)
        add_session(con, "tail", directory=directory.rstrip(), project_id="p1")
        add_row(con, "tail_row", "tail", completed=NOW - 4000)
        add_session(con, "foreign", directory=directory, project_id="p2")
        add_row(con, "foreign_row", "foreign", completed=NOW - 4000)
        scope = {"kind": "project", "directory": " /ärepo 😀 ", "projectId": "p1",
                 "chartProjectExact": True}

        chart = run_query(con, {"view": "chart", "scope": scope})
        self.assertEqual(sum(row["requests"] for row in chart["items"]), 202)
        self.assertEqual(chart["scopeKey"], "local:project: /ärepo 😀 ")
        self.assertEqual(chart["meta"]["projectKey"], {"projectId": "p1", "directoryKey": " /ärepo 😀 "})
        for view in ("requests", "sessions", "projects"):
            with self.subTest(view=view):
                req = {"view": view, "scope": scope, "limit": 100}
                result = run_query(con, req)
                ids = []
                while True:
                    self.assertTrue(result["ok"], result)
                    ids.extend(row["id"] if view == "requests" else row["sessionId"] for row in result["items"])
                    if not result.get("nextCursor"):
                        break
                    result = run_query(con, dict(req, cursor=result["nextCursor"]))
                self.assertEqual(len(ids), 202)
                self.assertEqual(len(set(ids)), 202)
                self.assertNotIn("trimmed_row" if view == "requests" else "trimmed", ids)
                self.assertNotIn("tail_row" if view == "requests" else "tail", ids)
                self.assertNotIn("foreign_row" if view == "requests" else "foreign", ids)
                self.assertIn("child_row" if view == "requests" else "child", ids)
        overview = run_query(con, {"view": "overview", "scope": scope})
        self.assertEqual(overview["items"][0]["requests"], 202)
        models = run_query(con, {"view": "models", "scope": scope})
        self.assertEqual(models["meta"]["rangeTotal"]["requests"], 202)
        cost = run_query(con, {"view": "cost", "scope": scope})
        self.assertEqual(cost["meta"]["rangeTotal"]["requests"], 202)
        trend = run_query(con, {"view": "trend", "scope": scope})
        self.assertEqual(sum(row["requests"] for row in trend["items"]), 202)
        percentiles = run_query(con, {"view": "percentiles", "scope": scope})
        self.assertEqual({row["candidateCount"] for row in percentiles["items"]}, {202})

    def test_chart_project_exact_cursor_rejects_different_identity_or_marker(self):
        con = fresh_con()
        self.addCleanup(con.close)
        for i in range(25):
            add_session(con, "s%02d" % i, directory="/proj ", project_id="p1")
            add_row(con, "r%02d" % i, "s%02d" % i, completed=NOW - 3000 + i)
        for sid, directory, pid in (("trimmed", "/proj", "p1"), ("foreign", "/proj ", "p2")):
            add_session(con, sid, directory=directory, project_id=pid)
            add_row(con, "r-" + sid, sid, completed=NOW - 3000)
        scope = {"kind": "project", "directory": "/proj ", "projectId": "p1", "chartProjectExact": True}
        req = {"view": "requests", "scope": scope, "limit": 20}
        first = run_query(con, req)
        cursor = first["nextCursor"]
        self.assertIsNotNone(cursor)
        second = run_query(con, dict(req, cursor=cursor))
        self.assertEqual(len(first["items"]) + len(second["items"]), 25)
        for changed in (dict(scope, directory="/proj"), dict(scope, projectId="p2"),
                        {"kind": "project", "directory": "/proj ", "projectId": "p1"}):
            with self.subTest(changed=changed):
                result = run_query(con, dict(req, scope=changed, cursor=cursor))
                self.assertEqual(result["reason"], "cursor_stale")

    def test_chart_project_exact_rejects_bad_marker_and_unsafe_directory(self):
        con = fresh_con()
        self.addCleanup(con.close)
        good_scope = {"kind": "project", "directory": "/proj", "projectId": "p1", "chartProjectExact": True}
        for marker in (False, None, 0, 1, "true", {}, []):
            result = run_query(con, {"view": "overview", "scope": dict(good_scope, chartProjectExact=marker)})
            self.assertEqual(result["reason"], "bad_request", marker)
        for scope in ({"kind": "today", "chartProjectExact": True},
                      {"kind": "session", "sessionId": "s1", "chartProjectExact": True},
                      {"kind": "project", "directory": "/proj", "chartProjectExact": True}):
            self.assertEqual(run_query(con, {"view": "overview", "scope": scope})["reason"], "bad_request")
        for directory in ("/pro\x00j", "/proj\x1f", "/proj\x7f", "/proj\x85", "/proj\ud800", "/" + "x" * 1024):
            with self.subTest(directory=repr(directory)):
                scope = dict(good_scope, directory=directory)
                self.assertEqual(run_query(con, {"view": "overview", "scope": scope})["reason"], "bad_request")
                self.assertEqual(run_query(con, {"view": "chart", "scope": scope})["reason"], "bad_request")
                without_marker = {key: value for key, value in scope.items() if key != "chartProjectExact"}
                self.assertEqual(run_query(con, {"view": "chart", "scope": without_marker})["reason"], "bad_request")

    def test_agent_filter_on_old_schema_is_unavailable(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        result = run_query(con, {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"},
                                 "filters": {"agent": "worker"}})
        self.assertEqual(result["reason"], "scope_unsupported")

    def test_drilldown_pins_chart_turn_and_rejects_other_session_turn(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_session(con, "s2")
        add_turn(con, "s1", "t1", NOW - 9000)
        add_turn(con, "s1", "t2", NOW - 3000)
        add_row(con, "old", "s1", turn="t1", completed=NOW - 9000)
        add_row(con, "new", "s1", turn="t2", completed=NOW - 3000)
        add_row(con, "foreign", "s2", turn="t3", completed=NOW - 2000)
        req = {"view": "requests", "scope": {"kind": "turn", "sessionId": "s1", "chartTurnId": "t1"},
               "filters": {"chartRange": True, "fromMs": NOW - 12000, "toMs": NOW - 1000}}
        result = run_query(con, req)
        self.assertEqual(result["meta"]["turnId"], "t1")
        self.assertEqual([row["id"] for row in result["items"]], ["old"])
        req["scope"]["chartTurnId"] = "t3"
        self.assertEqual(run_query(con, req)["reason"], "scope_unknown")


if __name__ == "__main__":
    unittest.main()
