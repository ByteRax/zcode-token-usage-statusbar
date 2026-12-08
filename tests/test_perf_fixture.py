# -*- coding: utf-8 -*-
"""RaxBox Performance 合成夹具（tests/helpers/perf_fixture.py）的冻结事实与旧出口 golden。

夹具是 P2 起全部指标测试的地基：这里锁三样东西——
- schema 与行数：按宿主实库只读探针抄录的列、约束、索引；各变体的行数与关键行；
- 手算期望值自洽：tests/helpers/perf_scenarios.json 里的区间与最近秩期望，用独立的一毫秒暴力法重算一遍，
  防止把算错的期望值钉进后续实现的测试；
- 旧出口 golden：真实 zusage.py 在同一份夹具上跑出会话均速、最近有效请求、usage-v1 汇总，
  后续性能域的指标必须与这些数对得上（交叉对账的锚点）。

全部合成数据，不含任何真实用户内容；子进程用最小环境与临时 HOME，不读个人配置、不联网。

运行：python3 -B -m unittest discover -s tests -p 'test_perf_fixture.py'
"""
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tests.helpers import perf_fixture as fx  # noqa: E402
from tests.helpers.py_test_support import load_module  # noqa: E402

zusage = load_module("perf_fixture_zusage", REPO / "zusage.py")

HOST_TABLES = {"session", "model_usage", "turn_usage", "tool_usage", "session_target", "workflow_run",
               "workflow_activity", "session_task_link", "dwf_run", "dwf_node", "dwf_event", "dwf_actor",
               "session_runtime_presence", "todo", "message", "part", "session_entry"}
LEGACY_TABLES = HOST_TABLES - {"session_target", "workflow_run", "workflow_activity", "session_task_link",
                               "dwf_run", "dwf_node", "dwf_event", "dwf_actor", "session_runtime_presence"}
FULL_COUNTS = {"session": 12, "model_usage": 76, "turn_usage": 7, "tool_usage": 4, "session_target": 1,
               "session_task_link": 2, "dwf_run": 1, "dwf_node": 2, "dwf_event": 5, "dwf_actor": 2,
               "session_runtime_presence": 3, "todo": 3}
# 宿主实库在这 17 张表上的全部次要索引（照录，含表达式索引）；autoindex 另算
HOST_INDEXES = {
    "session_trace_idx", "session_task_type_idx", "session_parent_idx", "session_workspace_idx", "session_project_idx",
    "model_usage_query_source_idx", "model_usage_trace_idx", "model_usage_session_turn_idx",
    "model_usage_started_model_idx", "turn_usage_started_idx",
    "tool_usage_session_turn_idx", "tool_usage_started_tool_idx", "tool_usage_session_tool_call_idx",
    "workflow_run_definition_idx", "workflow_run_parent_session_idx", "workflow_run_cwd_status_idx",
    "workflow_activity_child_session_idx", "workflow_activity_run_status_idx",
    "session_task_link_activity_idx", "session_task_link_parent_idx", "session_task_link_root_workflow_idx",
    "dwf_run_cwd_idx", "dwf_run_parent_session_idx", "dwf_node_artifact_idx", "dwf_node_run_idx",
    "dwf_event_artifact_idx", "dwf_actor_run_idx", "todo_session_idx",
    "message_session_sequence_idx", "message_session_time_created_id_idx",
    "part_session_message_sequence_idx", "part_message_sequence_idx", "part_session_idx", "part_message_id_id_idx",
    "session_entry_time_created_idx", "session_entry_session_type_idx", "session_entry_session_idx",
}


def tables_of(con):
    return {r[0] for r in con.execute(
        "select name from sqlite_master where type='table' and name not like 'sqlite_%'")}


def cols_of(con, table):
    return [r[1] for r in con.execute("PRAGMA table_info(%s)" % table)]


def brute_force_intervals(spans, wall):
    """一毫秒暴力法：逐毫秒数并存活动，得到与实现无关的区间统计。"""
    lo, hi = wall
    buckets, working, active, overlap, peak = {}, 0, 0, 0, 0
    for t in range(lo, hi):
        live = [s for s in spans if s["start"] <= t < s["end"]]
        n = len(live)
        working += n
        if n:
            active += 1
        if n > 1:
            overlap += 1
        peak = max(peak, n)
        key = "overlap" if n > 1 else (live[0]["category"] if n == 1 else "unknown")
        buckets[key] = buckets.get(key, 0) + 1
    return {"wall": hi - lo, "working": working, "active": active, "overlap": overlap,
            "concurrency": working / (hi - lo), "peak": peak, "exclusive": buckets}


def nearest_rank(samples, percent):
    """最近秩：升序后取第 ceil(n·p) 个（整数运算，不依赖被测实现）。"""
    ordered = sorted(samples)
    if not ordered:
        return None
    rank = -(-len(ordered) * percent // 100)
    return ordered[rank - 1]


class PerfFixtureSchemaTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="perf-fixture-schema-"))
        self.addCleanup(shutil.rmtree, str(self.dir), ignore_errors=True)

    def open(self, variant):
        path = fx.build(self.dir / variant.replace(":", "-"), variant)
        con = sqlite3.connect(zusage._ro_db_uri(path), uri=True)   # 只读 URI 一律经 zusage._ro_db_uri
        self.addCleanup(con.close)
        return con

    def test_full_variant_matches_host_schema(self):
        con = self.open("full")
        self.assertEqual(tables_of(con), HOST_TABLES)
        self.assertEqual(cols_of(con, "model_usage")[:8],
                         ["id", "logical_request_id", "attempt_index", "session_id", "turn_id", "trace_id", "span_id",
                          "assistant_message_id"])
        self.assertEqual(len(cols_of(con, "model_usage")), 40)
        for table in sorted(HOST_TABLES):
            self.assertEqual(con.execute("select count(*) from %s" % table).fetchone()[0],
                             FULL_COUNTS.get(table, 0), table)
        names = {r[0] for r in con.execute(
            "select name from sqlite_master where type='index' and name not like 'sqlite_%'")}
        self.assertEqual(names, HOST_INDEXES, "次要索引集合必须与宿主实库逐名相同")
        # 表级 UNIQUE 约束各有一个 autoindex：session_task_link(child_session_id)、workflow_activity(run_id, call_path, attempt)
        self.assertEqual(con.execute("select count(*) from pragma_index_list('workflow_activity') where origin='u'").fetchone()[0], 1)
        rw = sqlite3.connect(str(self.dir / "full" / "db.sqlite"))   # 约束要有写入才触发的了：单独开一个可写连接试
        self.addCleanup(rw.close)
        rw.execute("insert into workflow_run values ('wf-dup','d','n','script',null,'/synthetic/project',null,'h',null,null,"
                   "'pending',null,null,0,null,null,1,1,1,null)")
        activity = "insert into workflow_activity (id, run_id, call_index, call_path, type, input_hash, status, " \
                   "time_created, time_updated) values (?,'wf-dup',0,'/x','agent','h','completed',1,1)"
        rw.execute(activity, ("a1",))
        with self.assertRaises(sqlite3.IntegrityError):
            rw.execute(activity, ("a2",))
        rw.rollback()
        self.assertEqual(con.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        self.assertEqual(con.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_query_plan_uses_host_indexes(self):
        con = self.open("full")
        plan = " ".join(r[3] for r in con.execute(
            "explain query plan select id from model_usage where session_id=? and turn_id=?", ("s", "t")))
        self.assertIn("model_usage_session_turn_idx", plan)

    def test_legacy_variant_drops_only_optional_columns(self):
        con = self.open("legacy_schema")
        self.assertEqual(tables_of(con), LEGACY_TABLES)
        for table, gone in fx.LEGACY_DROP["col"].items():
            self.assertFalse(set(gone) & set(cols_of(con, table)), (table, set(gone) & set(cols_of(con, table))))
            self.assertIn("id" if table == "session" else "session_id", cols_of(con, table))
        self.assertEqual(con.execute("select count(*) from model_usage where query_source is null").fetchone()[0], 1)
        self.assertEqual(con.execute("PRAGMA integrity_check").fetchone()[0], "ok")

    def test_empty_corrupt_missing_variants(self):
        empty = self.open("empty")
        self.assertEqual(tables_of(empty), HOST_TABLES)
        for table in sorted(HOST_TABLES):
            self.assertEqual(empty.execute("select count(*) from %s" % table).fetchone()[0], 0, table)
        self.assertEqual(fx.build(self.dir / "corrupt", "corrupt").read_bytes()[:24], b"this is not a sqlite dat")
        bad = sqlite3.connect(str(self.dir / "corrupt" / "db.sqlite"))
        self.addCleanup(bad.close)
        with self.assertRaises(sqlite3.DatabaseError):
            bad.execute("select 1 from model_usage")
        self.assertFalse(fx.build(self.dir / "missing", "missing").exists())

    def test_scale_variant_rows_are_deterministic_and_stably_ordered(self):
        con = self.open("scale:1000")
        self.assertEqual(con.execute("select count(*) from model_usage where session_id=?",
                                     (fx.SID["scale"],)).fetchone()[0], 1000)
        rows = con.execute("select id, started_at from model_usage where session_id=? order by started_at, id",
                           (fx.SID["scale"],)).fetchall()
        self.assertEqual(rows[0], ("s00000000", fx.at("scale")))
        self.assertEqual(rows[-1][0], "s00000999")
        self.assertEqual(len({r[1] for r in rows}), 1000, "每条请求的时刻互不相同，游标排序无歧义")

    def test_every_row_keeps_host_time_identities(self):
        """实库恒等式对夹具每一行成立：请求时长与首字延迟由三个时间列推出；工具上报执行时长不大于墙钟。"""
        con = self.open("full")
        con.row_factory = sqlite3.Row
        bad = [r["id"] for r in con.execute("select * from model_usage") if r["duration_ms"] != r["completed_at"] - r["started_at"]]
        self.assertEqual(bad, [], "duration_ms 必须 = completed_at − started_at")
        bad = [r["id"] for r in con.execute("select * from model_usage") if r["first_token_at"] is not None
               and r["first_token_at"] > r["started_at"] and r["time_to_first_token_ms"] != r["first_token_at"] - r["started_at"]]
        self.assertEqual(bad, [], "time_to_first_token_ms 必须 = first_token_at − started_at")
        self.assertEqual(con.execute("select count(*) from model_usage where first_token_at <= started_at "
                                     "and time_to_first_token_ms is not null").fetchone()[0], 0, "首字即开始的行不记首字延迟")
        over = con.execute("select count(*) from tool_usage where completed_at is not null and duration_ms > "
                           "completed_at - started_at").fetchone()[0]
        self.assertEqual(over, 0, "工具上报执行时长不得大于墙钟")
        self.assertEqual(con.execute("select count(*) from model_usage where input_tokens < cache_read_input_tokens").fetchone()[0], 0,
                         "输入已含缓存")

    def test_turn_and_tool_rows_are_pinned(self):
        """轮表与工具表的关键行内容：后续实现拿它们当区间与口径的实体，改坏了必须有断言红。"""
        con = self.open("full")
        con.row_factory = sqlite3.Row
        a = fx.SID["a"]
        turns = {r["turn_id"]: dict(r) for r in con.execute("select * from turn_usage where session_id=?", (a,))}
        self.assertEqual((turns["turn_weighted"]["duration_ms"], turns["turn_weighted"]["model_request_count"],
                          turns["turn_weighted"]["output_tokens"]), (30000, 3, 2300))
        self.assertEqual((turns["turn_parallel"]["started_at"], turns["turn_parallel"]["completed_at"]),
                         (fx.at("a", 1), fx.at("a", 1) + 20000))
        self.assertEqual((turns["turn_mixed"]["duration_ms"], turns["turn_mixed"]["tool_call_count"]), (15000, 1))
        self.assertNotIn("turn_live", turns, "进行中的轮没有轮表行")
        rel = con.execute("select * from turn_usage where session_id=?", (fx.SID["b"],)).fetchone()
        self.assertEqual((rel["model_request_count"], rel["duration_ms"], rel["output_tokens"]), (10, 183000, 8120))
        tools = {r["id"]: dict(r) for r in con.execute("select * from tool_usage")}
        base = fx.at("a", 2)
        self.assertEqual((tools["tl-m1"]["started_at"], tools["tl-m1"]["completed_at"], tools["tl-m1"]["duration_ms"]),
                         (base + 5000, base + 12000, 7000))
        ask = tools["tl-ask"]
        self.assertEqual((ask["duration_ms"], ask["completed_at"] - ask["started_at"]), (14000, 180000),
                         "等用户类工具：上报执行时长远小于墙钟，差额是等待")
        self.assertEqual((ask["tool_name"], ask["status"], ask["approval_status"]), ("AskUserQuestion", "completed", "none"))
        err = tools["tl-err"]
        self.assertEqual((err["status"], err["exit_code"], err["error_type"]), ("error", 1, "tool_execution_failed"))
        live = tools["tl-live"]
        self.assertEqual((live["status"], live["completed_at"], live["duration_ms"], live["time_to_first_output_ms"]),
                         ("running", None, -1, -1), "进行中的工具行：缺 completed_at、时长是 −1 哨兵")

    def test_scenario_spans_bind_to_fixture_rows(self):
        """期望值 JSON 里的区间跨度与夹具行逐值绑定：夹具行被平移或改长，这里先红。"""
        sc = fx.scenarios()
        con = self.open("full")
        con.row_factory = sqlite3.Row
        for name, turn, hour, ids in (("parallel", "turn_parallel", 1, ("p1", "p2")), ("mixed", "turn_mixed", 2, ("m1", "tl-m1"))):
            base = fx.at("a", hour)
            self.assertEqual(sc[name]["wall_ms"][1] - sc[name]["wall_ms"][0], sc[name]["expected"]["wall"])
            for span in sc[name]["spans"]:
                row = con.execute("select * from %s where id=?" % ("tool_usage" if span["id"].startswith("tl-") else "model_usage"),
                                  (span["id"],)).fetchone()
                kind = "tool" if span["id"].startswith("tl-") else "generation"
                self.assertEqual(span["category"], kind, span["id"])
                self.assertEqual((base + span["start"], base + span["end"]),
                                 (row["started_at"], row["completed_at"]), span["id"])
            turn_row = con.execute("select * from turn_usage where session_id=? and turn_id=?", (fx.SID["a"], turn)).fetchone()
            self.assertEqual((turn_row["started_at"], turn_row["completed_at"]),
                             (base + sc[name]["wall_ms"][0], base + sc[name]["wall_ms"][1]), name)

    def test_reliability_counts_read_from_database(self):
        """可靠性期望 8 / 1 / 1 是从库里数出来的，不是 JSON 自洽算术。"""
        want = fx.scenarios()["reliability"]["from_db"]
        con = self.open("full")
        # 宿主状态值 error 在指标字典里叫失败（failed）；取消是独立终态
        got = dict(con.execute("select status, count(*) from model_usage where session_id=? group by status",
                               (fx.SID["b"],)).fetchall())
        self.assertEqual({"completed": got.get("completed"), "failed": got.get("error"), "cancelled": got.get("cancelled")}, want)
        self.assertEqual(con.execute("select count(*) from model_usage where session_id=? and cancelled_by_user=1",
                                     (fx.SID["b"],)).fetchone()[0], 1, "取消行由用户发起")
        self.assertEqual(con.execute("select count(*) from model_usage where session_id=? and status='error' "
                                     "and error_type='server_error'", (fx.SID["b"],)).fetchone()[0], 1)
        retry = con.execute("select count(*), sum(retry_count > 0), sum(error_type = 'rate_limited') "
                            "from model_usage where session_id=?", (fx.SID["retry"],)).fetchone()
        self.assertEqual(tuple(retry), (10, 3, 3), "重试会话：十条里三条带重试计数与限流错误类型")

    def test_deterministic_rebuild_is_byte_identical(self):
        a = fx.build(self.dir / "a", "full")
        b = fx.build(self.dir / "b", "full")
        self.assertEqual(a.read_bytes(), b.read_bytes(), "两次构建必须逐字节相同（无随机数、无时钟）")


class PerfFixtureScenariosTests(unittest.TestCase):
    def test_interval_expectations_match_brute_force(self):
        for name in ("parallel", "mixed"):
            case = fx.scenarios()[name]
            got = brute_force_intervals(case["spans"], case["wall_ms"])
            expect = case["expected"]
            for key in ("wall", "working", "active", "overlap", "peak"):
                self.assertEqual(got[key], expect[key], (name, key))
            self.assertEqual(got["exclusive"], expect["exclusive"], name)
            self.assertAlmostEqual(got["concurrency"], expect["concurrency"], places=9, msg=name)
            self.assertEqual(sum(expect["exclusive"].values()), expect["wall"], name + " 互斥分桶之和必须等于墙钟")

    def test_nearest_rank_expectations(self):
        for case in fx.scenarios()["nearest_rank"]:
            self.assertEqual(len(case["samples"]), case["n"])
            for key, want in case["expected"].items():
                self.assertEqual(nearest_rank(case["samples"], int(key[1:])), want, (case["samples"], key))

    def test_weighted_expectation_ignores_ineligible_request(self):
        sc = fx.scenarios()["weighted"]
        rated = [r for r in sc["requests"] if r["eligible"]]
        self.assertEqual(len(rated), sc["expected"]["eligible"])
        self.assertEqual(len(sc["requests"]), sc["expected"]["total"])
        self.assertAlmostEqual(sum(r["out"] for r in rated) * 1000 / sum(r["ms"] for r in rated), sc["expected"]["tps"])
        arithmetic = sum(r["out"] / (r["ms"] / 1000) for r in rated) / len(rated)
        self.assertEqual(arithmetic, 300.0)
        self.assertNotAlmostEqual(arithmetic, sc["expected"]["tps"], places=3, msg="算术平均 300 不是加权 166.67")

    def test_ttft_gradient_expectations(self):
        case = fx.scenarios()["ttft_gradient"]
        samples = [case["first_ms"] + i * case["step_ms"] for i in range(case["n"])]
        for key in ("p50", "p90"):
            self.assertEqual(nearest_rank(samples, int(key[1:])), case["expected"][key], key)
        self.assertIsNone(case["expected"]["p95"], "P95 至少 100 个样本：30 个不足，不出数")

    def test_reliability_expectations(self):
        sc = fx.scenarios()
        known = sc["reliability"]["from_db"]
        den = sum(known.values())
        expect = sc["reliability"]["expected"]
        self.assertEqual(den, expect["denominator"])
        self.assertAlmostEqual(known["completed"] / den, expect["success"])
        self.assertAlmostEqual(known["failed"] / den, expect["failure"])
        self.assertAlmostEqual(known["cancelled"] / den, expect["cancel"])
        live = sc["reliability_with_live"]
        self.assertEqual(live["running"] + live["unknown"], live["expected"]["excluded"])
        self.assertEqual(live["expected"]["denominator"], den, "运行中与未知不进分母")


class PerfFixtureLegacyGoldenTests(unittest.TestCase):
    """真实 zusage.py 旧出口在同一份夹具上的数：性能域后续指标要对得上。"""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="perf-fixture-golden-"))
        self.home = Path(tempfile.mkdtemp(prefix="perf-fixture-home-"))
        self.addCleanup(shutil.rmtree, str(self.dir), ignore_errors=True)
        self.addCleanup(shutil.rmtree, str(self.home), ignore_errors=True)

    def run_cli(self, db, *args):
        env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP") if k in os.environ}
        env.update(ZCODE_SESSION_DB_PATH=str(db), HOME=str(self.home), USERPROFILE=str(self.home))
        out = subprocess.run([sys.executable, "-B", str(REPO / "zusage.py"), *args], capture_output=True,
                             encoding="utf-8", env=env, stdin=subprocess.DEVNULL, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr or out.stdout)
        return json.loads(out.stdout)

    def recent(self, frame, sid):
        return next(r for r in frame["recent"] if r["sid"] == sid)

    def test_snapshot_session_a(self):
        frame = self.run_cli(fx.build(self.dir / "full", "full"), "json", fx.SID["a"])
        want = fx.scenarios()["legacy_golden"]["session_a"]
        row = self.recent(frame, fx.SID["a"])
        self.assertEqual(row["avg_tps"], want["avg_tps"])
        self.assertEqual({k: row["last"][k] for k in ("tps", "duration_ms", "ttft_ms")}, want["last"])
        self.assertEqual(row["last"]["model"], fx.FAST)
        self.assertEqual((row["last"]["startedAt"], row["last"]["endedAt"]),
                         (fx.at("a", 3), fx.at("a", 3) + 5000), "最近一次请求的起止必须同属一条请求")
        self.assertAlmostEqual(row["speed_segs"][0]["v"], want["speed_segs0"], places=9)
        self.assertEqual(row["speed_segs"][0]["n"], 3, "加权轮三条请求都进段，缺窗口那条不进分子分母")
        self.assertEqual(row["requests"], 7)
        self.assertIn("speed_history", frame)
        self.assertIsNone(frame.get("local_error"))

    def test_usage_v1_weighted_window(self):
        want = fx.scenarios()["legacy_golden"]["usage_v1_window"]
        out = self.run_cli(fx.build(self.dir / "full", "full"), "usage-v1", "--since-ms", str(fx.T0 + want["since_ms"]),
                           "--until-ms", str(fx.T0 + want["until_ms"]), "--summary")
        self.assertEqual(out["summary"]["aggregate_tps"], want["aggregate_tps"])
        self.assertEqual(out["summary"]["rated_requests"], want["rated_requests"])
        self.assertEqual(out["summary"]["requests"], want["requests"])
        self.assertEqual([r["identity"]["record_key"] for r in out["records"]], ["zcode:w1", "zcode:w2"])
        self.assertEqual(out["records"][0]["metrics"]["generation_window_ms"]["quality"], "derived")

    def test_null_query_source_counts_as_main_only_in_legacy_variant(self):
        want = fx.scenarios()["legacy_golden"]["null_source_session"]
        full = self.run_cli(fx.build(self.dir / "full", "full"), "json", fx.SID["hist"])
        self.assertEqual(self.recent(full, fx.SID["hist"])["avg_tps"], 500.0,
                         "现行 schema 的 query_source 非空：NULL 行插不进去，只剩 h2")
        legacy = self.run_cli(fx.build(self.dir / "legacy", "legacy_schema"), "json", fx.SID["hist"])
        row = self.recent(legacy, fx.SID["hist"])
        self.assertIsNone(legacy.get("local_error"), "旧宿主形态下旧快照必须照常出数")
        self.assertEqual(row["requests"], 2)
        self.assertEqual(row["avg_tps"], want["avg_tps_if_null_counts_as_main"])
        self.assertEqual(row["last"]["tps"], want["avg_tps_if_null_dropped"])

    def test_cover_rules_come_from_data(self):
        con = sqlite3.connect(zusage._ro_db_uri(fx.build(self.dir / "full", "full")), uri=True)
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        covers = zusage._provider_first_token_cover_rules(con)
        self.assertTrue(covers.covers(fx.PROVIDER, fx.COVER), "首字延迟不随推理 token 增长：首块即落章成立")
        self.assertFalse(covers.covers(fx.PROVIDER, fx.REASON), "首字延迟随推理 token 线性增长：不成立")
        windows = []
        for rid in ("cv0", "rs0"):
            r = con.execute("select * from model_usage where id=?", (rid,)).fetchone()
            windows.append(zusage._row_gen_ms(r, covers))
        cv, rs = (con.execute("select * from model_usage where id=?", (rid,)).fetchone() for rid in ("cv0", "rs0"))
        self.assertEqual(windows, [cv["completed_at"] - cv["first_token_at"], rs["completed_at"] - rs["started_at"]])


if __name__ == "__main__":
    unittest.main()
