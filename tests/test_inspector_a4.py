# -*- coding: utf-8 -*-
"""Usage Inspector 3.0 A4 条件指标（specs/stat-inspector-3.md §6/§7）的隔离回归。

全部走合成内存库（绝不读真实用量库）；只覆盖 Python 数据面，不改渲染端：
- P10 nearest-rank 边界：n=20 恰给值、n=19 省键（沿用既有 _percentile，不平均）；
- 覆盖键 rateRequestCoverage/ttftCoverage/durationCoverage（round4，分母 0 省键）
  与样本键 ratedSamples/ttftSamples/durationSamples（计数 0 是有效值）；
- intervalStats：合法 [started,completed) 区间的并集/跨度/间隙/均值与峰值并发
  （扫线同刻「结束先于开始」半开语义），重叠/相邻/间断/非法（started>=completed/
  缺时间戳）/跨午夜，区间帽截断明示 intervalsTruncated；
- calendarStats：本地活跃日去重（含 DST 切换日的 23 小时日）、activeDayAvg、
  calendarDayAvg（今天未过完不计入分母，partialTodayTokens 单列）、peakDay、
  完整日帽截断明示 calendarTruncated；
- 视图隔离：intervalStats/calendarStats/覆盖键只在显式 percentiles 视图出现，
  overview 视图无这些键（零默认查询）。

运行：python3 -B -m unittest tests/test_inspector_a4.py
"""
import calendar
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tests.helpers.py_test_support import load_module  # noqa: E402
from tests.test_usage_detail import (  # noqa: E402  共享合成库夹具（包导入，非裸同级）
    fresh_con, add_session, add_row, NOW)

ZUSAGE = load_module("zusage_inspector_a4", REPO / "zusage.py")

K = 1000   # 1 秒（毫秒），区间用例的可读系数
DAY_MS = 86400000


def run_query(con, body):
    """走本文件独立加载的 zusage 实例查询面（跳过宿主门/开库门）。"""
    return ZUSAGE._ud_query(con, body)


def pct(con):
    return run_query(con, {"view": "percentiles", "scope": {"kind": "all_projects"}})


def pct_ranged(con, from_ms, to_ms):
    """带显式窗（filters.fromMs/toMs）的 percentiles 查询——默认 7 天窗外数据必用。"""
    return run_query(con, {"view": "percentiles", "scope": {"kind": "all_projects"},
                           "filters": {"fromMs": from_ms, "toMs": to_ms}})


def day_key(ms):
    return ZUSAGE._ud_local_day_key(ms)


class A4Base(unittest.TestCase):
    def setUp(self):
        ZUSAGE._COVERS_CACHE.update(ts=0.0, set=frozenset())

    def tearDown(self):
        ZUSAGE._COVERS_CACHE.update(ts=0.0, set=frozenset())

    def fixture(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        return con

    def use_tz(self, tz):
        if not hasattr(time, "tzset"):
            self.skipTest("需要 POSIX tzset 切换时区")
        old = os.environ.get("TZ")
        os.environ["TZ"] = tz
        time.tzset()
        self.addCleanup(self._restore_tz, old)

    def _restore_tz(self, old):
        if old is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = old
        time.tzset()

    def add_interval(self, con, rid, start, end):
        """只服务 intervalStats 的最小行（ttft/dur 置 0，隔离其余三集）。"""
        add_row(con, rid, "s1", started=start, first=None, completed=end,
                dur=0, ttft=0, inp=1, out=0, reas=0, cw=0, cr=0, total=1)


class P10Tests(A4Base):
    """P10 nearest-rank：沿用 _percentile 的 ceil(0.1*n) 最近秩；n<20 省键。"""

    def test_p10_present_at_20_samples_with_nearest_rank_value(self):
        con = self.fixture()
        for i in range(20):
            started = NOW - 100000 + i * K
            add_row(con, "r%02d" % i, "s1", started=started, first=started + 2 * K,
                    completed=started + 12 * K, dur=9000 + i, ttft=100 + i,
                    inp=10, out=100 + i, reas=0, cw=0, cr=0)
        item = {it["metric"]: it for it in pct(con)["items"]}
        # ceil(0.1*20)=2 → 三集各取第 2 小样本
        self.assertEqual(item["tps"]["p10Tps"], 10.1)     # tps=10.0..11.9 → 第 2 小 10.1
        self.assertEqual(item["ttft"]["p10Ttft"], 101)    # 100..119 → 101
        self.assertEqual(item["dur"]["p10Dur"], 9001)     # 9000..9019 → 9001
        # 既有 P50/P95 语义与单位键名不变（20 样本：p50=第 10 小、p95=第 19 小=118）
        self.assertEqual(item["ttft"]["p50Ms"], 109)
        self.assertEqual(item["ttft"]["p95Ms"], 118)

    def test_p10_omitted_below_20_samples(self):
        con = self.fixture()
        for i in range(19):
            started = NOW - 100000 + i * K
            add_row(con, "r%02d" % i, "s1", started=started, first=started + 2 * K,
                    completed=started + 12 * K, dur=9000 + i, ttft=100 + i,
                    inp=10, out=100 + i, reas=0, cw=0, cr=0)
        item = {it["metric"]: it for it in pct(con)["items"]}
        self.assertNotIn("p10Tps", item["tps"])      # n=19<20：三集一律省键不给值
        self.assertNotIn("p10Ttft", item["ttft"])
        self.assertNotIn("p10Dur", item["dur"])
        self.assertEqual(item["ttft"]["p50Ms"], 109)     # P50 门控 5 不受影响
        self.assertNotIn("p95Ms", item["ttft"])          # P95 门控 20：19 样本不给值


class CoverageTests(A4Base):
    """覆盖键按集合分别计数（round4）；分母 0 省键；样本键计数恒给（0 有效）。"""

    def test_coverage_keys_round4_per_set(self):
        con = self.fixture()
        add_row(con, "r1", "s1", completed=NOW - 3000)                     # main，未评分（无时间窗）
        add_row(con, "r2", "s1", started=NOW - 5000, first=NOW - 4000,
                completed=NOW - 3000, reas=0)                              # main，评分（窗口 1s）
        add_row(con, "r3", "s1", source="subagent", completed=NOW - 2000,
                ttft=0)                                                    # 非 main，ttft 缺
        meta = pct(con)["meta"]
        self.assertEqual(meta["ratedSamples"], 1)
        self.assertEqual(meta["ttftSamples"], 2)          # r3 ttft=0 不入集
        self.assertEqual(meta["durationSamples"], 3)      # 默认 dur=2000 全部有效
        self.assertEqual(meta["rateRequestCoverage"], 0.5)     # 1 评分 / 2 main 候选
        self.assertEqual(meta["ttftCoverage"], 0.6667)         # 2 / 3 全体候选
        self.assertEqual(meta["durationCoverage"], 1.0)        # 3 / 3

    def test_rate_coverage_omitted_when_no_main_turn_candidate(self):
        con = self.fixture()
        add_row(con, "s1", "s1", source="subagent", completed=NOW - 2000)
        add_row(con, "s2", "s1", source="subagent", completed=NOW - 1000)
        meta = pct(con)["meta"]
        self.assertNotIn("rateRequestCoverage", meta)   # 速度集候选=0：省键不显 0
        self.assertEqual(meta["ratedSamples"], 0)
        self.assertEqual(meta["ttftCoverage"], 1.0)     # 候选>0、分子 0 → 0 集合的真实比率

    def test_empty_scope_omits_all_conditional_keys(self):
        con = self.fixture()   # 只有会话、零行：candidate=0
        env = pct(con)
        self.assertEqual(env["status"], "ready")
        for key in ("rateRequestCoverage", "ttftCoverage", "durationCoverage",
                    "intervalStats", "calendarStats"):
            self.assertNotIn(key, env["meta"], key)
        self.assertEqual(env["meta"]["ratedSamples"], 0)
        self.assertEqual(env["meta"]["ttftSamples"], 0)
        self.assertEqual(env["meta"]["durationSamples"], 0)
        for it in env["items"]:
            self.assertEqual((it["sampleCount"], it["candidateCount"]), (0, 0))
            self.assertNotIn("p10Tps", it)


class IntervalStatsTests(A4Base):
    """区间并集与并发（扫线）：重叠合并、相邻半开不虚增、间断有 gap、非法剔除。"""

    def meta(self, con):
        return pct(con)["meta"]["intervalStats"]

    def test_overlapping_intervals_merge(self):
        con = self.fixture()
        t = NOW - 100000
        self.add_interval(con, "a", t, t + 10 * K)
        self.add_interval(con, "b", t + 5 * K, t + 15 * K)
        st = self.meta(con)
        self.assertEqual(st["intervalCount"], 2)
        self.assertEqual(st["sumIntervalsMs"], 20 * K)
        self.assertEqual(st["activeMs"], 15 * K)          # 并集 [t,t+15K)
        self.assertEqual(st["spanMs"], 15 * K)
        self.assertEqual(st["gapMs"], 0)
        self.assertEqual(st["meanConcurrency"], 1.3333)   # 20000/15000
        self.assertEqual(st["peakConcurrency"], 2)
        self.assertEqual(st["coverageIntervals"], 1.0)
        self.assertNotIn("invalidIntervals", st)
        self.assertNotIn("intervalsTruncated", st)

    def test_adjacent_intervals_half_open_peak_is_one(self):
        con = self.fixture()
        t = NOW - 100000
        self.add_interval(con, "a", t, t + 10 * K)
        self.add_interval(con, "b", t + 10 * K, t + 20 * K)   # [0,10) 与 [10,20) 不重叠
        st = self.meta(con)
        self.assertEqual(st["activeMs"], 20 * K)      # 首尾相接并入同一并集段
        self.assertEqual(st["peakConcurrency"], 1)    # 半开边界：同刻结束先于开始
        self.assertEqual(st["gapMs"], 0)
        self.assertEqual(st["meanConcurrency"], 1.0)

    def test_disjoint_intervals_have_gap(self):
        con = self.fixture()
        t = NOW - 100000
        self.add_interval(con, "a", t, t + 10 * K)
        self.add_interval(con, "b", t + 20 * K, t + 30 * K)
        st = self.meta(con)
        self.assertEqual(st["sumIntervalsMs"], 20 * K)
        self.assertEqual(st["activeMs"], 20 * K)
        self.assertEqual(st["spanMs"], 30 * K)
        self.assertEqual(st["gapMs"], 10 * K)
        self.assertEqual(st["peakConcurrency"], 1)

    def test_invalid_intervals_counted_and_excluded(self):
        con = self.fixture()
        t = NOW - 100000
        self.add_interval(con, "zero", t, t)                  # started==completed：非法
        self.add_interval(con, "back", t + 10 * K, t + 5 * K)  # started>completed：非法
        add_row(con, "notime", "s1", started=None, first=None,
                completed=NOW - 3000, dur=0, ttft=0, inp=1, out=0, reas=0,
                cw=0, cr=0, total=1)                          # 缺 started_at：非法
        self.add_interval(con, "ok", t, t + 10 * K)
        st = self.meta(con)
        self.assertEqual(st["invalidIntervals"], 3)
        self.assertEqual(st["intervalCount"], 1)
        self.assertEqual(st["coverageIntervals"], 0.25)
        self.assertEqual(st["activeMs"], 10 * K)
        self.assertEqual(st["peakConcurrency"], 1)

    def test_interval_across_local_midnight_is_one_span(self):
        self.use_tz("America/New_York")
        con = self.fixture()
        start = int(time.mktime((2026, 3, 8, 23, 30, 0, 0, 0, -1))) * 1000
        end = int(time.mktime((2026, 3, 9, 1, 0, 0, 0, 0, -1))) * 1000
        self.assertEqual(day_key(start), "2026-03-08")   # 前置：夹具确实跨本地午夜
        self.assertEqual(day_key(end), "2026-03-09")
        self.add_interval(con, "night", start, end)
        st = pct_ranged(con, start - DAY_MS, end + DAY_MS)["meta"]["intervalStats"]
        self.assertEqual(st["intervalCount"], 1)
        self.assertEqual(st["sumIntervalsMs"], 5400 * K)
        self.assertEqual(st["activeMs"], 5400 * K)       # 单区间：并集=区间本身
        self.assertEqual(st["spanMs"], 5400 * K)
        self.assertEqual(st["gapMs"], 0)
        self.assertEqual(st["peakConcurrency"], 1)

    def test_interval_cap_truncates_with_explicit_flag(self):
        con = self.fixture()
        t = NOW - 100000
        for rid in ("a", "b", "c", "d"):
            self.add_interval(con, rid, t, t + 10 * K)   # 四条完全相同的区间
        with patch.object(ZUSAGE, "_UD_INTERVAL_CAP", 2):
            st = self.meta(con)
        self.assertTrue(st["intervalsTruncated"])        # 只对前 2 条计算并明示
        self.assertEqual(st["intervalCount"], 2)
        self.assertEqual(st["coverageIntervals"], 0.5)
        self.assertEqual(st["sumIntervalsMs"], 20 * K)
        self.assertEqual(st["activeMs"], 10 * K)
        self.assertEqual(st["peakConcurrency"], 2)
        self.assertNotIn("invalidIntervals", st)


class CalendarStatsTests(A4Base):
    """日历统计：本地日去重（含 DST）、日均分母口径、峰值日、截断帽。"""

    def test_active_days_dedup_across_dst_transition_day(self):
        self.use_tz("America/New_York")
        con = self.fixture()
        # 2026-03-08 是春季拨快日（本地仅 23 小时）：01:00 EST 与 23:00 EDT 同属一个本地日
        t1 = calendar.timegm((2026, 3, 8, 6, 0, 0)) * 1000    # 本地 01:00 EST
        t2 = calendar.timegm((2026, 3, 9, 3, 0, 0)) * 1000    # 本地 23:00 EDT（同一天）
        t3 = calendar.timegm((2026, 3, 9, 16, 0, 0)) * 1000   # 本地次日 12:00 EDT
        self.assertEqual(day_key(t1), "2026-03-08")   # 前置自检：环境时区生效
        self.assertEqual(day_key(t2), "2026-03-08")
        self.assertEqual(day_key(t3), "2026-03-09")
        start = calendar.timegm((2026, 3, 1, 0, 0, 0)) * 1000
        end = calendar.timegm((2026, 4, 1, 0, 0, 0)) * 1000
        for rid, ts, total in (("a", t1, 100), ("b", t2, 200), ("c", t3, 400)):
            add_row(con, rid, "s1", started=ts, first=ts, completed=ts,
                    inp=1, out=0, reas=0, cw=0, cr=0, total=total)
        cal = pct_ranged(con, start, end)["meta"]["calendarStats"]
        self.assertEqual(cal["activeDays"], 2)            # DST 切换日的两个完成时刻并作一日
        self.assertEqual(cal["totalTokens"], 700)
        self.assertEqual(cal["activeDayAvg"], 350)        # 700/2
        self.assertEqual(cal["calendarDayAvg"], 350)      # 完整日=2（今天远在范围外）
        self.assertEqual(cal["peakDay"], {"day": "2026-03-09", "total": 400})
        self.assertNotIn("partialTodayTokens", cal)       # 今天不在范围内
        self.assertNotIn("calendarTruncated", cal)

    def test_today_partial_single_out_and_excluded_from_calendar_denominator(self):
        con = self.fixture()
        local = time.localtime(NOW / 1000.0)
        midnight = int(time.mktime((local.tm_year, local.tm_mon, local.tm_mday,
                                    0, 0, 0, 0, 0, -1))) * 1000
        today_row = NOW - 1000
        yesterday_row = midnight - 12 * 3600 * 1000       # 昨天（−12h 恒落上一个本地日，DST 同）
        self.assertEqual(day_key(today_row), day_key(NOW))     # 前置：今天行确属今天
        self.assertNotEqual(day_key(yesterday_row), day_key(NOW))
        add_row(con, "today", "s1", started=today_row, first=today_row,
                completed=today_row, inp=1, out=0, reas=0, cw=0, cr=0, total=300)
        add_row(con, "yday", "s1", started=yesterday_row, first=yesterday_row,
                completed=yesterday_row, inp=1, out=0, reas=0, cw=0, cr=0, total=500)
        cal = pct(con)["meta"]["calendarStats"]
        self.assertEqual(cal["activeDays"], 2)
        self.assertEqual(cal["totalTokens"], 800)
        self.assertEqual(cal["activeDayAvg"], 400)        # 800/2（activeDays 含今天）
        self.assertEqual(cal["partialTodayTokens"], 300)  # 今天已完成量单列
        self.assertEqual(cal["calendarDayAvg"], 800)      # 完整日仅昨天 1 天；分母不含今天
        self.assertEqual(cal["peakDay"], {"day": day_key(yesterday_row), "total": 500})

    def test_all_data_today_omits_calendar_day_avg(self):
        con = self.fixture()
        t = NOW - 1000
        self.assertEqual(day_key(t), day_key(NOW))        # 前置：不在午夜首秒附近
        add_row(con, "a", "s1", started=t, first=t, completed=t,
                inp=1, out=0, reas=0, cw=0, cr=0, total=42)
        cal = pct(con)["meta"]["calendarStats"]
        self.assertEqual(cal["activeDays"], 1)
        self.assertEqual(cal["partialTodayTokens"], 42)
        self.assertNotIn("calendarDayAvg", cal)           # 完整日数=0：省键不显 0
        self.assertNotIn("calendarTruncated", cal)
        self.assertEqual(cal["peakDay"], {"day": day_key(t), "total": 42})

    def test_peak_day_tie_picks_earliest_day(self):
        con = self.fixture()
        base = NOW - 20 * DAY_MS   # 两天各一笔、总量相同 → 峰值日取最早
        add_row(con, "a", "s1", started=base, first=base, completed=base,
                inp=1, out=0, reas=0, cw=0, cr=0, total=100)
        add_row(con, "b", "s1", started=base + DAY_MS, first=base + DAY_MS,
                completed=base + DAY_MS, inp=1, out=0, reas=0, cw=0, cr=0, total=100)
        cal = pct_ranged(con, NOW - 30 * DAY_MS, NOW - 5 * DAY_MS)["meta"]["calendarStats"]
        self.assertEqual(cal["activeDays"], 2)
        self.assertEqual(cal["peakDay"], {"day": day_key(base), "total": 100})

    def test_complete_days_cap_truncates_with_explicit_flag(self):
        con = self.fixture()
        base = NOW - 20 * DAY_MS   # 8 个连续完整日（今天之前），总量递增
        for i in range(8):
            ts = base + i * DAY_MS
            add_row(con, "d%d" % i, "s1", started=ts, first=ts, completed=ts,
                    inp=1, out=0, reas=0, cw=0, cr=0, total=(i + 1) * 1000)
        with patch.object(ZUSAGE, "_UD_CALENDAR_DAY_CAP", 5):
            cal = pct_ranged(con, NOW - 30 * DAY_MS, NOW - 5 * DAY_MS)["meta"]["calendarStats"]
        self.assertTrue(cal["calendarTruncated"])         # 完整日 8 > 帽 5：截断明示
        self.assertEqual(cal["activeDays"], 8)            # 活跃日不去重截断
        self.assertEqual(cal["totalTokens"], 36000)
        self.assertEqual(cal["activeDayAvg"], 4500)       # 36000/8
        self.assertEqual(cal["calendarDayAvg"], 7200)     # total/截断后分母 5
        self.assertEqual(cal["peakDay"], {"day": day_key(base + 7 * DAY_MS), "total": 8000})

    def test_rows_without_completed_at_produce_no_calendar_group(self):
        con = self.fixture()
        add_row(con, "a", "s1", completed=None)   # status=completed 但无完成时刻
        self.assertNotIn("calendarStats", pct(con)["meta"])


class ViewIsolationTests(A4Base):
    """A4 键只在显式 percentiles 视图出现；overview 零这些键（零默认查询）。"""

    def test_interval_and_calendar_keys_absent_from_overview(self):
        con = self.fixture()
        t = NOW - 100000
        add_row(con, "a", "s1", started=t, first=t + K, completed=t + 10 * K,
                inp=10, out=20, reas=0, cw=0, cr=0)
        add_row(con, "b", "s1", started=t + 15 * K, first=t + 16 * K,
                completed=t + 25 * K, inp=10, out=30, reas=0, cw=0, cr=0)
        ov = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})
        new_keys = ("intervalStats", "calendarStats", "ratedSamples", "ttftSamples",
                    "durationSamples", "rateRequestCoverage", "ttftCoverage",
                    "durationCoverage")
        for key in new_keys:
            self.assertNotIn(key, ov["meta"], key)
            for it in ov["items"]:
                self.assertNotIn(key, it, key)
        pe = pct(con)
        self.assertIn("intervalStats", pe["meta"])
        self.assertIn("calendarStats", pe["meta"])
        self.assertEqual(pe["meta"]["intervalStats"]["intervalCount"], 2)
        self.assertEqual(pe["meta"]["calendarStats"]["activeDays"], 1)


if __name__ == "__main__":
    unittest.main()
