# -*- coding: utf-8 -*-
"""会话压缩标注：现代库按原生事件身份配对；无 part 的旧库保留 v421 请求表。"""
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from tests.helpers.py_test_support import load_module

ZUSAGE = load_module("zusage_test", "zusage.py")


def make_db(case):
    con = sqlite3.connect(":memory:")
    case.addCleanup(con.close)
    con.execute(
        """create table model_usage(
             id integer primary key, session_id text, query_source text,
             status text, started_at integer, completed_at integer,
             input_tokens integer, output_tokens integer,
             cache_read_input_tokens integer, cache_creation_input_tokens integer,
             model_id text)"""
    )
    return con


def req(con, sid, started, completed, input_tokens, query_source="main_turn",
        status="completed", cr=0, cw=0, model="glm-4.6"):
    con.execute(
        "insert into model_usage(session_id, query_source, status, started_at,"
        " completed_at, input_tokens, output_tokens, cache_read_input_tokens,"
        " cache_creation_input_tokens, model_id) values(?,?,?,?,?,?,?,?,?,?)",
        (sid, query_source, status, started, completed, input_tokens, 10, cr, cw, model),
    )


class SessionCompactionsTest(unittest.TestCase):
    def test_boundary_alignment_and_cache_fields(self):
        con = make_db(self)
        sid = "s1"
        req(con, sid, 100, 200, 1000)                    # 压缩前 main_turn
        req(con, sid, 300, 400, 1200)                    # 压缩前末条（=before）
        con.execute(
            "insert into model_usage(session_id, query_source, status, started_at,"
            " completed_at, input_tokens, output_tokens, cache_read_input_tokens,"
            " cache_creation_input_tokens, model_id) values(?,?,?,?,?,?,?,?,?,?)",
            (sid, "compact", "completed", 500, 900, 2000, 3210, 0, 0, "glm-4.6"),
        )                                                # 压缩总结请求（摘要输出 3,210）
        req(con, sid, 950, 990, 0)                       # 零值空行：必须被 input>0 守卫跳过
        req(con, sid, 1000, 1100, 480, cr=100, cw=20)    # 压缩后首条（=after，带缓存）
        req(con, sid, 1200, 1300, 500, cr=480)           # 更晚请求：不得污染 after
        out = ZUSAGE._session_compactions(con, [sid])
        self.assertEqual(len(out[sid]), 1)
        rec = out[sid][0]
        self.assertEqual(rec["ts"], 900)                 # ts=compact 行完成时刻
        self.assertEqual(rec["b"], 1200)                 # 压缩前末条 main_turn input
        self.assertEqual(rec["a"], 480)                  # 压缩后首条（input>0）main_turn input
        self.assertEqual(rec["cr"], 100)
        self.assertEqual(rec["cw"], 20)
        self.assertEqual(rec["out"], 3210)               # v428：摘要长度=compact 行 output
        self.assertEqual(rec["dur"], 400)                # v428：压缩耗时=completed-started
        self.assertNotIn("alt", rec)                     # 同模型执行：不产 alt

    def test_missing_completed_at_falls_back_to_started_at(self):
        """v433 兜底锁：compact 行 completed_at=NULL 时 after 窗口随 done_at 用 started_at 兜底。"""
        con = make_db(self)
        sid = "s1"
        req(con, sid, 100, 200, 1000)
        req(con, sid, 300, 400, 1200)
        con.execute(
            "insert into model_usage(session_id, query_source, status, started_at,"
            " completed_at, input_tokens, output_tokens, cache_read_input_tokens,"
            " cache_creation_input_tokens, model_id) values(?,?,?,?,?,?,?,?,?,?)",
            (sid, "compact", "completed", 500, None, 2000, 3210, 0, 0, "glm-4.6"),
        )                                                # completed_at 缺失：done_at 兜底 started_at=500
        req(con, sid, 600, 700, 480)                     # 压缩后首条
        rec = ZUSAGE._session_compactions(con, [sid])[sid][0]
        self.assertEqual(rec["a"], 480, "completed_at 缺失不得让 after 窗口塌陷到 >0 取错首条")
        self.assertEqual(rec["ts"], 500)                 # ts 侧既有兜底（completed_at or started_at or 0）

    def test_non_main_turn_rows_never_pollute_boundaries(self):
        """v433 竞争场景锁：before/after 只取 main_turn——变异删掉 query_source 过滤时本例必红。"""
        con = make_db(self)
        sid = "s1"
        req(con, sid, 100, 200, 1000)
        req(con, sid, 300, 400, 1200)                                    # 压缩前末条 main_turn（=before）
        req(con, sid, 450, 470, 900, query_source="sub")                 # 竞争行：比 main_turn 更晚的非 main_turn（input>0）
        req(con, sid, 500, 900, 2000, query_source="compact")
        req(con, sid, 960, 980, 700, query_source="sub")                 # after 侧竞争行：早于真正的压缩后首条
        req(con, sid, 1000, 1100, 480)
        rec = ZUSAGE._session_compactions(con, [sid])[sid][0]
        self.assertEqual(rec["b"], 1200, "before 只取 main_turn（sub 行更晚也不得当选）")
        self.assertEqual(rec["a"], 480, "after 只取 main_turn（更早的 sub 行不得当选）")
        self.assertNotIn("alt", rec)

    def test_alt_model_when_compaction_model_differs(self):
        con = make_db(self)
        sid = "s1"
        req(con, sid, 100, 200, 1000)
        req(con, sid, 300, 400, 1200, model="glm-4.5-air")
        req(con, sid, 500, 900, 2000, query_source="compact", model="glm-4.5-air")
        req(con, sid, 1000, 1100, 480, model="glm-4.6")   # 会话已切回 glm-4.6
        rec = ZUSAGE._session_compactions(con, [sid])[sid][0]
        self.assertEqual(rec["alt"], "glm-4.5-air")      # 压缩执行者≠会话模型 → 带 alt
        # 压缩后无请求：无法比对，不产 alt
        con2 = make_db(self)
        req(con2, "s2", 100, 200, 1000, model="glm-4.5-air")
        req(con2, "s2", 500, 900, 2000, query_source="compact", model="glm-4.5-air")
        rec2 = ZUSAGE._session_compactions(con2, ["s2"])["s2"][0]
        self.assertNotIn("alt", rec2)
        self.assertNotIn("a", rec2)

    def test_ordering_matches_multiple_compactions(self):
        con = make_db(self)
        sid = "s2"
        req(con, sid, 100, 150, 900)
        req(con, sid, 200, 300, 1000, query_source="compact")
        req(con, sid, 400, 450, 400)
        req(con, sid, 500, 600, 800, query_source="compact")
        req(con, sid, 700, 750, 350)
        out = ZUSAGE._session_compactions(con, [sid])
        self.assertEqual([r["ts"] for r in out[sid]], [300, 600])
        self.assertEqual([(r["b"], r["a"]) for r in out[sid]], [(900, 400), (400, 350)])

    def test_sessions_without_compactions_omitted(self):
        con = make_db(self)
        req(con, "plain", 100, 200, 500)
        self.assertIsNone(ZUSAGE._session_compactions(con, ["plain"]))

    def test_unfinished_compaction_row_not_a_boundary(self):
        con = make_db(self)
        sid = "s3"
        req(con, sid, 100, 200, 900)
        req(con, sid, 300, 400, 1000, query_source="compact", status="failed")
        self.assertIsNone(ZUSAGE._session_compactions(con, [sid]))

    def test_before_after_absent_when_no_adjacent_turn(self):
        con = make_db(self)
        sid = "s4"
        req(con, sid, 500, 900, 2000, query_source="compact")
        out = ZUSAGE._session_compactions(con, [sid])
        # ts/out/dur 恒带，b/a/cr/cw 省略（消费端不拼数字段）
        self.assertEqual(out[sid], [{"ts": 900, "out": 10, "dur": 400}])

    def test_safe_wrapper_swallows_missing_table(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        self.assertIsNone(ZUSAGE._session_compactions_safe(con, ["s1"]))
        self.assertIsNone(ZUSAGE._session_compactions_safe(None, ["s1"]))
        self.assertIsNone(ZUSAGE._session_compactions_safe(con, []))


class CompactEventsTest(unittest.TestCase):
    """与 compact-persistence.ts 一样，timeline 与隐藏摘要的边界是两条不同的 compaction part。"""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = str(Path(tmp.name) / "fixture.sqlite")
        self.con = sqlite3.connect(self.path)
        self.addCleanup(self.con.close)
        self.con.executescript("""
            create table part (id text primary key, message_id text, session_id text,
                time_created integer, time_updated integer, data text, sequence integer);
            create index part_session_idx on part(session_id);
            create table model_usage (id integer primary key, session_id text, turn_id text,
                trace_id text, query_source text, status text, started_at integer, completed_at integer,
                model_id text, input_tokens integer, output_tokens integer, reasoning_tokens integer,
                cache_read_input_tokens integer, cache_creation_input_tokens integer);
        """)

    def part(self, pid, mid, data, sid="s"):
        self.con.execute("insert into part values (?,?,?,1,1,?,0)",
                         (pid, mid, sid, data if isinstance(data, str) else json.dumps(data)))

    def event(self, n, start=1000, end=1500, sid="s", timeline=None, boundary=None):
        op, ref = "cmp_%d" % n, "msg_%d" % n
        common = dict(boundaryId="b_%d" % n, preCompactTokenCount=10000,
                      postCompactTokenCount=7500, truePostCompactTokenCount=3456)
        tl = dict(common, type="compaction", timelineStatus="completed", operationId=op,
                  time=dict(start=start, end=end), summaryMessageId=ref)
        tl.update(timeline or {})
        b = dict(common, summaryMessageIds=[ref], turnId="turn_1", traceId="trace_1", summarySource="model")
        b.update(boundary or {})
        self.part("tl_" + str(n), "timeline_" + str(n), tl, sid)
        self.part("bd_" + str(n), ref, dict(type="compaction", operationId=op, compactBoundary=b), sid)

    def usage(self, start=1100, end=1400, turn="turn_1", trace="trace_1", sid="s",
              status="completed", source="compact", model="summary", out=321):
        self.con.execute("insert into model_usage values(null,?,?,?,?,?,?,?,?,1000,?,900,700,600)",
                         (sid, turn, trace, source, status, start, end, model, out))

    def records(self):
        return ZUSAGE._session_compactions(self.con, ["s"])["s"]

    def test_success_event_without_followup_has_native_metrics_and_unique_output(self):
        self.event(1)
        self.part("txt", "msg_1", {"type": "text", "text": "private summary compaction"})
        self.part("mirror", "timeline_1", {"type": "timeline", "timelineType": "context_compaction",
                                          "operationId": "cmp_1", "status": "completed"})
        self.usage(800, 900, source="main_turn", model="summary")
        self.usage(1000, 1050, status="error")
        self.usage()
        self.assertEqual(self.records(), [{"op": "cmp_1", "ref": "msg_1", "ts": 1500, "dur": 500,
                                           "b": 10000, "a": 3456, "no": 1, "alt": "summary", "out": 321}])

    def test_more_than_24_same_turn_not_in_insert_order_and_ignored_failures(self):
        for n in reversed(range(1, 28)):
            self.event(n, n * 1000, n * 1000 + 500)
            self.usage(n * 1000, n * 1000 + 500, out=n)
        for n, status in enumerate(("failed", "skipped", "started", "retrying", "interrupted"), 30):
            self.event(n, timeline={"timelineStatus": status})
        rows = self.records()
        self.assertEqual([(r["op"], r["out"], r["no"], r.get("prev")) for r in rows],
                         [("cmp_%d" % n, n, n, None if n == 1 else n * 1000 - 500) for n in range(1, 28)])

    def test_never_guess_request_by_partial_keys_or_incomplete_window(self):
        self.event(1)
        for kwargs in ({"sid": "other"}, {"turn": "turn_2"}, {"turn": "turn_1 "}, {"trace": "wrong"},
                       {"turn": None}, {"trace": None}, {"source": "main_turn"}, {"status": "cancelled"},
                       {"start": 999}, {"end": 1501}, {"end": None}, {"start": 1401}):
            self.usage(**kwargs)
        row, = self.records()
        self.assertNotIn("alt", row)
        self.assertNotIn("out", row)
        self.usage(start=1000, end=1500, out=0)
        self.assertEqual(self.records()[0]["alt"], "summary")
        self.assertNotIn("out", self.records()[0])   # 原生缺 usage 时也会填 0

    def test_completed_with_missing_usage_or_failed_network_sample_only_shows_model(self):
        for i in range(1, 5):
            self.event(i, i * 1000, i * 1000 + 500)
            self.usage(i * 1000 + 100, i * 1000 + 300, model="actual", out=100)
        self.con.execute("alter table model_usage add column raw_usage_json text")
        self.con.execute("alter table model_usage add column error_type text")
        self.con.execute("alter table model_usage add column retry_count integer default 0")
        self.con.execute("update model_usage set raw_usage_json=? where id!=1", ('{"outputTokens":100}',))
        self.con.execute("update model_usage set error_type='timeout' where id=2")
        self.con.execute("update model_usage set retry_count=1 where id=3")
        rows = self.records()
        self.assertEqual([r.get("alt") for r in rows], ["actual"] * 4)
        self.assertEqual([r.get("out") for r in rows], [None, None, None, 100])

    def test_multiple_completed_and_overlapping_claims_suppress_both_fields(self):
        self.event(1)
        self.event(2, 1250, 1600)
        self.event(3, 2000, 2500)
        self.usage(1100, 1200)
        self.usage(1300, 1400)   # 同时落入 1、2，不能先淘汰多候选的 1 再让 2 认领
        self.usage(2100, 2200)
        self.usage(2300, 2400, out=0)   # 缺用量的成功请求也参与判重
        rows = self.records()
        self.assertEqual(len(rows), 3)
        for row in rows:
            self.assertNotIn("alt", row)
            self.assertNotIn("out", row)

    def test_missing_boundary_keys_or_non_model_source_never_attribute_usage(self):
        for n, change in enumerate(({"turnId": ""}, {"traceId": None}, {"summarySource": "session_memory"}), 1):
            self.event(n, n * 1000, n * 1000 + 500, boundary=change)
            self.usage(n * 1000 + 100, n * 1000 + 400)
        rows = self.records()
        self.assertEqual(len(rows), 3)
        for row in rows:
            self.assertNotIn("alt", row)
            self.assertNotIn("out", row)

    def test_native_token_fallback_and_missing_usage_schema(self):
        self.con.execute("drop table model_usage")
        self.event(1, timeline={"truePostCompactTokenCount": None}, boundary={"truePostCompactTokenCount": 0})
        self.event(2, 2000, 2500, timeline={"truePostCompactTokenCount": None},
                   boundary={"truePostCompactTokenCount": None})
        self.event(3, 3000, 3500, timeline={"preCompactTokenCount": True}, boundary={"preCompactTokenCount": -1})
        first, second, third = self.records()
        self.assertEqual((first["a"], second["a"]), (0, 7500))
        self.assertNotIn("b", third)
        self.assertNotIn("out", first)
        self.assertNotIn("alt", first)

    def test_bad_parts_conflicting_ids_and_unpaired_success_do_not_guess(self):
        self.usage()
        self.part("bad", "m0", '{"type":"compaction",')
        self.part("array", "m1", ["compaction"])
        self.event(1, timeline={"summaryMessageId": "msg_4"})
        self.event(2, boundary={"summaryMessageIds": ["wrong"]})
        self.event(3, boundary={"boundaryId": "wrong"})
        self.event(4, timeline={"operationId": "cmp_9"})
        self.event(5, start=True)
        self.event(6, start=1600)
        self.event(7)
        self.con.execute("update part set session_id='other' where id='bd_7'")
        self.event(8)
        self.con.execute("update part set message_id='msg_different' where id='bd_8'")
        self.assertEqual(ZUSAGE._session_compactions_safe(self.con, ["s", "other"]), {"s": [], "other": []})
        self.event(10, 2000, 2500)
        row, = self.records()
        self.assertEqual((row["op"], row["no"]), ("cmp_10", 0))
        self.assertNotIn("prev", row)

    def test_duplicate_operation_or_summary_identity_is_not_resolved_by_order(self):
        self.event(1)
        self.event(2, 2000, 2500, timeline={"operationId": "cmp_1"})
        self.event(3, 3000, 3500)
        self.event(4, 4000, 4500, timeline={"summaryMessageId": "msg_3"})
        self.assertEqual(self.records(), [])

    def test_malformed_or_contradictory_boundary_never_attributes_a_request(self):
        self.event(1, timeline={"traceId": "trace_other"})
        self.event(2, 2000, 2500, timeline={"turnId": "different"})
        self.event(3, 3000, 3500, boundary={"traceId": ["trace_1"]})
        self.event(4, 4000, 4500, timeline={"boundaryId": ["bad"]}, boundary={"boundaryId": ["bad"]})
        for i in range(1, 5):
            self.usage(i * 1000, i * 1000 + 500)
        rows = self.records()
        self.assertEqual([r["op"] for r in rows], ["cmp_1", "cmp_2", "cmp_3"])
        for row in rows:
            self.assertNotIn("alt", row)
            self.assertNotIn("out", row)

    def test_late_boundary_then_usage_and_tied_end_times(self):
        self.event(1)
        self.con.execute("delete from part where id='bd_1'")
        self.con.commit()
        self.assertEqual(self.records(), [])
        self.part("late", "msg_1", {"type": "compaction", "operationId": "cmp_1", "compactBoundary": {
            "boundaryId": "b_1", "summaryMessageIds": ["msg_1"], "turnId": "turn_1", "traceId": "trace_1"}})
        self.con.commit()
        self.assertNotIn("alt", self.records()[0])
        self.usage()
        self.con.commit()
        self.assertEqual(self.records()[0]["out"], 321)
        self.event(2, 1450, 1500)
        self.con.commit()
        self.assertEqual([(r["no"], r.get("prev")) for r in self.records()], [(0, None), (0, None)])

    def test_part_only_writes_bust_empty_cache_and_updates_behind_tail_are_visible(self):
        self.event(1, timeline={"timelineStatus": "started"})
        self.usage()
        for i in range(100):
            self.part("f_%d" % i, "msg", {"type": "text", "text": "private"})
        self.con.commit()
        self.assertEqual(self.records(), [])
        statements = []
        self.con.set_trace_callback(statements.append)
        self.assertEqual(self.records(), [])
        self.assertFalse(any("from part " in sql.lower() for sql in statements), statements)
        writer = sqlite3.connect(self.path)
        self.addCleanup(writer.close)
        writer.execute("update part set data=replace(data,'started','completed') where id='tl_1'")
        writer.commit()
        records = self.records()
        self.assertEqual(records[0]["out"], 321)
        records[0]["out"] = -100
        self.assertEqual(self.records()[0]["out"], 321)
        writer.execute("update part set data=replace(data,'3456','3457') where id in ('tl_1','bd_1')")
        writer.execute("insert into part values('f_new','msg','s',1,1,'{}',0)")
        writer.commit()
        self.assertEqual(self.records()[0]["a"], 3457)
        scans = [sql for sql in statements if "from part " in sql.lower() and "data" in sql.lower()]
        self.assertTrue(scans)
        for sql in scans:
            self.assertRegex(sql.lower(), r"rowid in \(|rowid>\s*(?:[1-9]|\?)")
        writer.execute("delete from part where id='bd_1'")
        writer.commit()
        self.assertEqual(self.records(), [])


if __name__ == "__main__":
    unittest.main()
