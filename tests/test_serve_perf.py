# -*- coding: utf-8 -*-
"""serve 常驻服务的性能查询分支（2026-12-12，HUD 专用常驻实例走这里）。

覆盖：回包与一次性 `perf <op> <json>` 一致（只差不冻结的 as_of_ms）、坏请求回错误信封并带回一次性命令
此时的退出码、查询中途抛异常转成错误信封且服务不倒、每条性能查询后做一次垃圾回收、内存自报（状态行；
取不到就不出行；Windows 分支走 psapi）、快照请求照常、内核源码被热更新后回一行 zusage_stale 即退出
（修改时间、大小、文件号任一变了都算）。
"""
import importlib.util
import io
import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("zusage_serve_perf_test", REPO / "zusage.py")
zusage = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(zusage)
REAL_RSS = zusage._perf_serve_rss_bytes   # 真实的内存自报：绝大多数用例把它换成常数（各平台行为不同），专门几条用真的

# CV-81：进程内 serve 会按 TTL 拉新价表（真实联网、写 pricing-cache.json）：回归不出网。
_NO_PRICING_REFRESH = None


def setUpModule():
    global _NO_PRICING_REFRESH
    if zusage._pricing is None:
        return
    _NO_PRICING_REFRESH = mock.patch.object(zusage._pricing, "start_refresh", return_value=None)
    _NO_PRICING_REFRESH.start()


def tearDownModule():
    global _NO_PRICING_REFRESH
    if _NO_PRICING_REFRESH is not None:
        _NO_PRICING_REFRESH.stop()
        _NO_PRICING_REFRESH = None

SCHEMA = """
create table session (id text primary key, title text, parent_id text, time_created integer);
create table model_usage (id text primary key, session_id text, turn_id text, query_source text,
  agent text, provider_id text, model_id text, status text, started_at integer, first_token_at integer,
  completed_at integer, duration_ms integer, time_to_first_token_ms integer, input_tokens integer,
  output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
  cache_creation_input_tokens integer, computed_total_tokens integer, tool_call_count integer,
  retry_count integer, context_exceeded integer);
"""

NOW_S = 1766000000   # 冻结时钟：一次性与常驻两条路径的 as_of_ms 才可比
TZ = 480
RSS_LINE = '{"zusage_rss":'
RC_LINE = '{"zusage_rc":'
RSS_STUB = 64 * 1024 * 1024


class ServePerfTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "db.sqlite"
        con = sqlite3.connect(self.db)
        try:
            con.executescript(SCHEMA)
            con.execute("insert into session (id, title) values ('sess_p', 't')")
            for i in range(3):   # 同一小时内的三条请求：1000 tok / 4s ＝ 250 t/s
                con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                            ("rp%d" % i, "sess_p", "turn_p", "main_turn", "", "account:test", "model-x", "completed",
                             NOW_S * 1000 - (3 - i) * 30000, NOW_S * 1000 - (3 - i) * 30000 + 1000, NOW_S * 1000 - (3 - i) * 30000 + 5000,
                             5000, 1000, 10, 1000, 0, 0, 0, 1010, 0, 0, 0))
            con.commit()
        finally:
            con.close()
        for p in (mock.patch.object(zusage, "DB_PATH", self.db), mock.patch.object(zusage.time, "time", return_value=NOW_S)):
            p.start()
            self.addCleanup(p.stop)
        # 内存自报换成常数：Windows 上真函数要靠 psapi（ ctypes），各平台读数也不同；行结构不该跟着平台变
        rss = mock.patch.object(zusage, "_perf_serve_rss_bytes", return_value=RSS_STUB)
        self.rss_stub = rss.start()
        self.addCleanup(rss.stop)
        zusage._AGG_CACHE.clear()

    @property
    def overview(self):
        return {"perf_query": {"op": "overview", "body": {"schema_version": 1, "scope": {"kind": "session", "session_id": "sess_p"},
                                                        "granularity": "hour", "days": 1, "tz_offset_min": TZ, "query_id": "hud-today"}}}

    def run_serve(self, lines, with_status=False):
        """with_status：原样返回全部输出行；否则去掉状态行（内存、退出码），只留回包。"""
        out = io.StringIO()
        with mock.patch.object(zusage.sys, "stdin", io.StringIO("".join(lines))), mock.patch.object(zusage.sys, "stdout", out):
            zusage.serve()
        raw = out.getvalue().splitlines()
        if with_status:
            return raw
        return [x for x in raw if not x.startswith(RSS_LINE) and not x.startswith(RC_LINE)]

    @staticmethod
    def rss(raw):
        return [int(x[len(RSS_LINE):-1]) for x in raw if x.startswith(RSS_LINE)]

    @staticmethod
    def rcs(raw):
        return [int(x[len(RC_LINE):-1]) for x in raw if x.startswith(RC_LINE)]

    def run_cli(self, op, body):
        buf = io.StringIO()
        with redirect_stdout(buf):
            zusage._perf_cli([op, json.dumps(body)])
        return buf.getvalue().strip()

    def test_perf_query_line_answers_like_the_one_shot_cli(self):
        req = self.overview
        raw = self.run_serve(["\n", json.dumps(req) + "\n", json.dumps(req) + "\n"], with_status=True)   # 快照、性能、性能 交错
        self.assertEqual([x.startswith(RSS_LINE) for x in raw], [False, True, False, True, False], "快照一行一回；性能查询每条先回一行内存状态、再回回包")
        self.assertEqual(self.rcs(raw), [], "成功的查询没有退出码行")
        lines = [x for x in raw if not x.startswith(RSS_LINE)]
        self.assertEqual(len(lines), 3, "一行请求一行回包")
        snap, perf1, perf2 = lines
        self.assertNotIn('"perf_query"', snap)
        self.assertEqual(perf1, self.run_cli("overview", req["perf_query"]["body"]), "常驻回包与一次性 perf 命令逐字节一致")
        self.assertEqual(perf1, perf2, "同一进程再答一次，结果相同")
        env = json.loads(perf1)
        self.assertTrue(env["ok"] and env["op"] == "overview" and env["query_id"] == "hud-today", json.dumps(env)[:200])
        self.assertEqual(env["data"]["buckets"][-1]["weighted_tps"], 250.0, "桶内数据是真实算出来的")
        self.assertEqual(env["data"]["buckets"][-1]["models"], [{"provider_id": "account:test", "model_id": "model-x", "n": 3}], "桶带模型行")

    def test_bad_perf_query_gets_the_cli_error_envelope_and_serve_survives(self):
        bad = {"perf_query": {"op": "overview", "body": {"bogus": 1}}}
        worse = {"perf_query": "not-an-object"}
        reqs = [json.dumps(bad) + "\n", json.dumps(worse) + "\n", json.dumps(self.overview) + "\n"]
        raw = self.run_serve(reqs, with_status=True)
        lines = self.run_serve(reqs)
        self.assertEqual(lines[0], self.run_cli("overview", {"bogus": 1}), "坏 body：与一次性命令同一个错误信封")
        self.assertFalse(json.loads(lines[1])["ok"], "形状不对的 perf_query：错误信封，不裸栈")
        self.assertTrue(json.loads(lines[2])["ok"], "之后的好请求照常：单次失败不杀常驻进程")
        self.assertEqual(self.rcs(raw), [2, 2], "失败的查询：回包前多一行退出码，就是一次性命令此时的退出码")
        kinds = ["rss" if x.startswith(RSS_LINE) else "rc" if x.startswith(RC_LINE) else "ans" for x in raw]
        self.assertEqual(kinds, ["rss", "rc", "ans"] * 2 + ["rss", "ans"], "状态行在前、回包在后；成功的查询没有退出码行")

    def test_query_crash_becomes_an_internal_envelope_with_the_exit_code(self):
        """查询中途抛异常：转成 INTERNAL 错误信封（一次性命令此时带着栈以非零码退出），服务不倒。"""
        with mock.patch.object(zusage, "_perf_cli", side_effect=RuntimeError("boom in query")):
            raw = self.run_serve([json.dumps(self.overview) + "\n"], with_status=True)
        self.assertEqual(self.rcs(raw), [2])
        env = json.loads([x for x in raw if not x.startswith(RSS_LINE) and not x.startswith(RC_LINE)][0])
        self.assertEqual((env["v"], env["ok"], env["op"]), (1, False, None))
        self.assertEqual(env["error"]["code"], "INTERNAL")
        self.assertIn("boom in query", env["error"]["message"])
        lines = self.run_serve([json.dumps(self.overview) + "\n"])
        self.assertTrue(json.loads(lines[0])["ok"], "之后照常服务")

    def test_snapshot_lines_and_plain_bad_json_still_take_the_snapshot_path(self):
        lines = self.run_serve(["\n", "not json at all\n"])
        self.assertEqual(len(lines), 2)
        self.assertNotIn("perf", lines[0][:40])
        snap = json.loads(lines[1])
        self.assertEqual(snap.get("host"), "zcode", "坏 JSON 不进性能分支：照旧按快照请求答一份快照")
        self.assertNotIn("op", snap, "不是性能查询的信封")

    def test_each_perf_answer_is_preceded_by_a_memory_status_line(self):
        self.rss_stub.return_value = RSS_STUB
        raw = self.run_serve([json.dumps(self.overview) + "\n"] * 3, with_status=True)
        self.assertEqual([x.startswith(RSS_LINE) for x in raw], [True, False] * 3, "状态行在前、回包在后，每条查询一组")
        self.assertEqual(self.rss(raw), [RSS_STUB] * 3, "报的就是自报函数给的字节数")
        self.assertTrue(all(json.loads(x)["ok"] for x in raw if not x.startswith(RSS_LINE)))

    def test_no_memory_status_line_when_the_platform_cannot_report(self):
        """取不到内存（自报函数返回 None）：不出状态行，回包照常——主进程那边只按条数与闲换乘换新。"""
        self.rss_stub.return_value = None
        raw = self.run_serve([json.dumps(self.overview) + "\n"] * 2, with_status=True)
        self.assertEqual(len(raw), 2, "没有状态行")
        self.assertTrue(all(json.loads(x)["ok"] for x in raw))

    def test_memory_report_is_bytes_sized_when_the_platform_supports_it(self):
        value = REAL_RSS()
        if value is None:
            self.skipTest("这个平台取不到进程内存")
        self.assertIsInstance(value, int)
        self.assertGreater(value, 10 * 1024 * 1024, "这个进程光加载内核就远超 10MB，读数是字节量级: %r" % value)
        self.assertLess(value, 1 << 40, "不是页数、也不是 KB 当字节")

    def test_windows_memory_report_reads_the_working_set_via_psapi(self):
        """Windows 分支：psapi.GetProcessMemoryInfo(当前进程句柄, &结构体, sizeof) → WorkingSetSize。
        用假的 WinDLL 把调用形状走一遍；没有 WinDLL 的平台上真调用只会返回 None。"""
        import ctypes
        real = zusage._perf_serve_rss_windows()
        if hasattr(ctypes, "WinDLL"):   # 真有 WinDLL 的平台（Windows）：真调用必须读得到字节数
            self.assertIsInstance(real, int, "Windows 真调用：%r" % real)
        else:
            self.assertIsNone(real, "没有 WinDLL 的平台：拿不到就是 None，不抛")
        seen = {"ret": 1}

        class FakeLib:
            def __init__(self, name, **kwargs):
                self.name = name

            def __getattr__(self, attr):
                def fn(*args):
                    seen["call"] = (self.name, attr, args)
                    if attr == "GetCurrentProcess":
                        return 4242
                    if seen["ret"] == 0:
                        return 0
                    args[1]._obj.WorkingSetSize = 123 * 1024 * 1024
                    return 1
                return fn
        with mock.patch.object(ctypes, "WinDLL", FakeLib, create=True):
            self.assertEqual(zusage._perf_serve_rss_windows(), 123 * 1024 * 1024, "读的是结构体里的 WorkingSetSize（字节）")
            name, attr, args = seen["call"]
            self.assertEqual((name, attr), ("psapi", "GetProcessMemoryInfo"))
            self.assertEqual(args[0], 4242, "第一个参数是当前进程句柄")
            self.assertEqual(args[2], ctypes.sizeof(args[1]._obj), "cb 传的就是结构体自己的大小")
            seen["ret"] = 0
            self.assertIsNone(zusage._perf_serve_rss_windows(), "调用失败：返回 None")

    def test_gc_runs_after_each_perf_query_only(self):
        with mock.patch.object(zusage.gc, "collect", wraps=zusage.gc.collect) as gc1:
            self.run_serve(["\n"])
            self.assertEqual(gc1.call_count, 0, "快照请求不额外回收")
        with mock.patch.object(zusage.gc, "collect", wraps=zusage.gc.collect) as gc2:
            self.run_serve([json.dumps(self.overview) + "\n", json.dumps(self.overview) + "\n"])
            self.assertEqual(gc2.call_count, 2, "每条性能查询后回收一次")

    def _stale_run(self, changed):
        """第一条性能回包写出后，把内核源码文件的 stat 结果改掉一个字段，看下一条请求认不认得出源码变了。"""
        state = {"answered": False}
        real_stat = os.stat
        index = {"mtime": 8, "size": 6, "ino": 1}[changed]   # os.stat_result 十元组里的位置

        def stat(path, *a, **k):
            st = real_stat(path, *a, **k)
            if state["answered"] and str(path).endswith("zusage.py"):
                fields = [st.st_mode, st.st_ino, st.st_dev, st.st_nlink, st.st_uid, st.st_gid, st.st_size, st.st_atime, st.st_mtime, st.st_ctime]
                fields[index] += 1
                return os.stat_result(fields)
            return st

        class Out(io.StringIO):
            def write(self, text):
                n = super().write(text)
                if '"op":"overview"' in text:
                    state["answered"] = True
                return n

        out = Out()
        stdin = io.StringIO("".join([json.dumps(self.overview) + "\n"] * 3))
        with mock.patch.object(zusage.os, "stat", stat), mock.patch.object(zusage.sys, "stdin", stdin), mock.patch.object(zusage.sys, "stdout", out):
            zusage.serve()
        return [x for x in out.getvalue().splitlines() if not x.startswith(RSS_LINE) and not x.startswith(RC_LINE)]   # 状态行不算回包

    def test_stale_source_answers_zusage_stale_and_exits(self):
        for changed in ("mtime", "size", "ino"):
            with self.subTest(changed=changed):
                lines = self._stale_run(changed)
                self.assertTrue(json.loads(lines[0])["ok"], "源码没变时照常回答")
                self.assertEqual(lines[1:], ['{"zusage_stale":1}'], "源码的 %s 变了：回一行 zusage_stale 即退出，后面的请求不再处理" % changed)

    def test_unchanged_source_keeps_serving(self):
        """对照：stat 结果没变就不是过期——三条都照常回答（同一个伪造入口，只是一直不改）。"""
        state = {"answered": False}
        real_stat = os.stat

        class Out(io.StringIO):
            def write(self, text):
                n = super().write(text)
                if '"op":"overview"' in text:
                    state["answered"] = True   # 答过也不改 stat：下一条必须照常
                return n

        out = Out()
        stdin = io.StringIO("".join([json.dumps(self.overview) + "\n"] * 3))
        with mock.patch.object(zusage.os, "stat", real_stat), mock.patch.object(zusage.sys, "stdin", stdin), mock.patch.object(zusage.sys, "stdout", out):
            zusage.serve()
        lines = [x for x in out.getvalue().splitlines() if not x.startswith(RSS_LINE) and not x.startswith(RC_LINE)]
        self.assertEqual([json.loads(x)["ok"] for x in lines], [True, True, True])


if __name__ == "__main__":
    unittest.main()
