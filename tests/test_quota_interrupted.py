# -*- coding: utf-8 -*-
"""跨会话识别（v627，specs/quota-auto-resume.md §2.1）：zusage._quota_interrupted 的判据与快照门控。

判据：会话最后一条消息（按 sequence 倒序）是带 1308（model_rate_limited / rate_limited）错误的助手消息，
重置时刻从错误正文解析；只收 parent_id 为空、未删除未归档、last_outcome='error' 且 48 小时内更新过的主会话（维护者决定 2026-12-05；初版 24 小时）。
门控：桌面快照链（serve 常驻与一次性 json）带顶层 quota_interrupted；手机中继 lean 链、远端子查询
（ZUSAGE_REMOTE_CHILD=1）、不带开关的 snapshot() 调用一律不带。

session / message 两表用真库 DDL（2026-12-05 对 ~/.zcode/cli/db/db.sqlite 的 sqlite_master 逐字抄录）——
夹具 schema 必须对照真库（先例：model_id 列名事故）。其余表沿 test_all_projects_usage 的最小集，只供
snapshot() 整帧跑通。

运行：python3 -B -m unittest tests/test_quota_interrupted.py
"""
import importlib.util
import io
import json
import os
import sqlite3
import time
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = load("quota_interrupted_zusage", REPO / "zusage.py")


def setUpModule():
    # 进程内 serve 会起价表同步线程：打成空操作，避免测试真请求 models.dev 并写 pricing-cache.json
    zusage._pricing.start_refresh = lambda *a, **k: None

SESSION_DDL = """
create table session ( id text primary key, project_id text not null, workspace_id text, parent_id text,
  slug text not null, directory text not null, path text, title text not null, version text not null,
  share_url text, summary_additions integer, summary_deletions integer, summary_files integer,
  summary_diffs text, revert text, permission text, time_created integer not null, time_updated integer not null,
  time_compacting integer, time_archived integer, task_type text not null default 'interactive',
  title_source text not null default 'first_input'
    check(title_source in ('default', 'first_input', 'generated', 'custom')),
  title_message_id text, time_title_updated integer, trace_id text, time_deleted integer, last_outcome text,
  owner_project_path text);
create index session_parent_idx on session(parent_id);
create table message ( id text primary key,
  session_id text not null references session(id) on delete cascade,
  time_created integer not null, time_updated integer not null, data text not null, sequence integer);
create index message_session_time_created_id_idx on message(session_id, time_created, id);
create index message_session_sequence_idx on message(session_id, sequence, time_created, id);
"""
REST_DDL = """
create table model_usage (id text primary key, session_id text, turn_id text, query_source text,
  agent text, provider_id text, model_id text, status text, started_at integer, first_token_at integer,
  completed_at integer, duration_ms integer, time_to_first_token_ms integer, input_tokens integer,
  output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
  cache_creation_input_tokens integer, computed_total_tokens integer, tool_call_count integer,
  retry_count integer, context_exceeded integer);
create table turn_usage (session_id text, turn_id text, status text, model_request_count integer,
  model_retry_count integer, tool_call_count integer, tool_error_count integer, input_tokens integer,
  output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
  cache_creation_input_tokens integer, computed_total_tokens integer, duration_ms integer,
  time_to_first_token_ms integer);
create table tool_usage (session_id text, tool_name text, status text, duration_ms integer);
"""
NOW = int(datetime(2026, 12, 5, 14, 0, 0).timestamp() * 1000)
HOUR = 3600 * 1000
LIMIT_TEXT = "已达到 5 小时的使用上限。您的限额将在 2026-12-05 06:03:08 重置。"
RESET_AT = int(datetime(2026, 12, 5, 6, 3, 8).timestamp() * 1000)


def limit_error(text=LIMIT_TEXT, code="1308", reason="rate_limited"):
    """真库里 1308 错误消息的形状（message.data.error，2026-12-05 抄录，标识符已换占位）。"""
    return {"name": "AiSdkModelAdapterError", "data": {
        "message": "[1308][" + text + "][20261205055048c6829d2f7f3c41b4]",
        "code": "model_rate_limited",
        "attribution": {"source": "provider", "reason": reason, "errorPhase": "stream",
                        "exceptionKind": "provider_business", "providerId": "account:example",
                        "modelId": "GLM-X", "providerKind": "anthropic", "transport": "sse",
                        "statusCode": 429, "providerErrorCode": code, "retryable": False}}}


def server_error():
    return {"name": "AiSdkModelAdapterError", "data": {
        "message": "Provider returned a server error.", "code": "provider_server_error",
        "attribution": {"source": "provider", "reason": "server_error", "errorPhase": "stream",
                        "providerId": "account:example"}}}


def add_session(con, sid, parent=None, last_outcome="error", updated=NOW, deleted=None, archived=None,
                task_type="interactive"):
    con.execute(
        "insert into session (id, project_id, parent_id, slug, directory, title, version, time_created,"
        " time_updated, time_archived, task_type, title_source, time_deleted, last_outcome)"
        " values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (sid, "proj_x", parent, sid, "/repo", "任务 " + sid, "0.0.0", NOW - 72 * HOUR, updated, archived,
         task_type, "generated", deleted, last_outcome))


def add_message(con, sid, role, seq, error=None, at=NOW, raw=None):
    data = raw if raw is not None else json.dumps(
        {"role": role, **({"error": error} if error is not None else {})}, ensure_ascii=False)
    con.execute("insert into message (id, session_id, time_created, time_updated, data, sequence)"
                " values (?,?,?,?,?,?)", ("m_%s_%d" % (sid, seq), sid, at, at, data, seq))


class QuotaInterruptedTests(unittest.TestCase):
    def setUp(self):
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SESSION_DDL)
        self.addCleanup(self.con.close)

    def interrupted(self, sid):
        add_session(self.con, sid)
        add_message(self.con, sid, "user", 1, at=NOW - HOUR)
        add_message(self.con, sid, "assistant", 2, limit_error(), at=NOW - 8 * HOUR)

    def test_lists_main_session_whose_last_message_is_hour_limit_error(self):
        self.interrupted("sess_goal")
        out = zusage._quota_interrupted(self.con, now_ms=NOW)
        self.assertEqual(out, [{"sid": "sess_goal", "reset_at": RESET_AT, "at": NOW - 8 * HOUR}])

    def test_reset_time_follows_error_text_in_local_timezone(self):
        self.interrupted("sess_goal")
        out = zusage._quota_interrupted(self.con, now_ms=NOW)
        self.assertEqual(out[0]["reset_at"], RESET_AT)

    def test_order_follows_sequence_not_timestamp(self):
        """宿主按 sequence 排消息；后台通知补插的旧时间戳消息不该把真正的末条挤掉。"""
        self.interrupted("sess_goal")
        add_message(self.con, "sess_goal", "assistant", 3, limit_error("您的限额将在 2026-12-05 09:00:00 重置。"),
                    at=NOW - 30 * HOUR)   # sequence 更大但 time_created 更早
        out = zusage._quota_interrupted(self.con, now_ms=NOW)
        self.assertEqual(out[0]["reset_at"], int(datetime(2026, 12, 5, 9, 0, 0).timestamp() * 1000), "末条按 sequence 取")

    def test_child_sessions_are_not_listed(self):
        self.interrupted("sess_child")
        self.con.execute("update session set parent_id='sess_parent', task_type='subagent_child' where id='sess_child'")
        self.assertEqual(zusage._quota_interrupted(self.con, now_ms=NOW), [])

    def test_session_resumed_after_the_error_is_not_listed(self):
        for last in ("user", "assistant"):
            with self.subTest(last=last):
                con = sqlite3.connect(":memory:")
                con.row_factory = sqlite3.Row
                con.executescript(SESSION_DDL)
                self.addCleanup(con.close)
                add_session(con, "sess_resumed")
                add_message(con, "sess_resumed", "assistant", 1, limit_error(), at=NOW - HOUR)
                add_message(con, "sess_resumed", last, 2, at=NOW - 1000)   # 用户手动续跑：末条不再是限额错误
                self.assertEqual(zusage._quota_interrupted(con, now_ms=NOW), [])

    def test_other_errors_and_other_limit_codes_are_not_listed(self):
        cases = [server_error(), limit_error(code=None), limit_error(code="1309"),
                 limit_error(reason="server_error"), {"name": "X", "data": {"message": "boom"}}]
        for i, err in enumerate(cases):
            with self.subTest(case=i):
                con = sqlite3.connect(":memory:")
                con.row_factory = sqlite3.Row
                con.executescript(SESSION_DDL)
                self.addCleanup(con.close)
                add_session(con, "sess_e")
                add_message(con, "sess_e", "assistant", 1, err, at=NOW - HOUR)
                self.assertEqual(zusage._quota_interrupted(con, now_ms=NOW), [])

    def test_error_without_parseable_reset_time_is_skipped(self):
        self.interrupted("sess_goal")
        self.con.execute("update message set data=? where sequence=2",
                         (json.dumps({"role": "assistant", "error": limit_error("已达到 5 小时的使用上限。")}),))
        self.assertEqual(zusage._quota_interrupted(self.con, now_ms=NOW), [])

    def test_error_on_a_user_message_does_not_count(self):
        self.interrupted("sess_goal")
        self.con.execute("update message set data=? where sequence=2",
                         (json.dumps({"role": "user", "error": limit_error()}),))
        self.assertEqual(zusage._quota_interrupted(self.con, now_ms=NOW), [])

    def test_numeric_provider_error_code_is_normalized(self):
        """宿主若以数字形态写 providerErrorCode 同样认（按字符串比对）。"""
        self.interrupted("sess_goal")
        self.con.execute("update message set data=? where sequence=2",
                         (json.dumps({"role": "assistant", "error": limit_error(code=1308)}),))
        self.assertEqual([x["sid"] for x in zusage._quota_interrupted(self.con, now_ms=NOW)], ["sess_goal"])

    def test_interruptions_older_than_48h_are_not_listed(self):
        """窗口 48 小时（维护者决定 2026-12-05）：一夜没开电脑的隔日中断仍要认，两天前的陈旧中断不收。"""
        self.interrupted("sess_old")
        self.con.execute("update session set time_updated=? where id='sess_old'", (NOW - 49 * HOUR,))
        self.assertEqual(zusage._quota_interrupted(self.con, now_ms=NOW), [])
        self.con.execute("update session set time_updated=? where id='sess_old'", (NOW - 30 * HOUR,))
        self.assertEqual([x["sid"] for x in zusage._quota_interrupted(self.con, now_ms=NOW)], ["sess_old"],
                         "初版 24 小时窗口会漏掉隔日中断")
        self.con.execute("update session set time_updated=? where id='sess_old'", (NOW - 47 * HOUR,))
        self.assertEqual([x["sid"] for x in zusage._quota_interrupted(self.con, now_ms=NOW)], ["sess_old"])

    def test_archived_deleted_and_recovered_sessions_are_not_listed(self):
        self.interrupted("sess_ok")
        add_session(self.con, "sess_arch", archived=NOW)
        add_message(self.con, "sess_arch", "assistant", 1, limit_error(), at=NOW - HOUR)
        add_session(self.con, "sess_del", deleted=NOW)
        add_message(self.con, "sess_del", "assistant", 1, limit_error(), at=NOW - HOUR)
        add_session(self.con, "sess_done", last_outcome="completed")
        add_message(self.con, "sess_done", "assistant", 1, limit_error(), at=NOW - HOUR)
        self.assertEqual([x["sid"] for x in zusage._quota_interrupted(self.con, now_ms=NOW)], ["sess_ok"])

    def test_malformed_message_rows_are_skipped(self):
        for i, raw in enumerate(["not json", "[1,2,3]", json.dumps({"role": "assistant", "error": "x"}),
                                 json.dumps({"role": "assistant", "error": {"data": "x"}})]):
            with self.subTest(case=i):
                con = sqlite3.connect(":memory:")
                con.row_factory = sqlite3.Row
                con.executescript(SESSION_DDL)
                self.addCleanup(con.close)
                add_session(con, "sess_bad")
                add_message(con, "sess_bad", "assistant", 1, raw=raw, at=NOW - HOUR)
                self.assertEqual(zusage._quota_interrupted(con, now_ms=NOW), [])

    def test_sorted_by_interruption_time_and_capped_at_8(self):
        for n in range(10):
            add_session(self.con, "sess_%02d" % n)
            add_message(self.con, "sess_%02d" % n, "assistant", 1, limit_error(), at=NOW - (100 - n) * 60000)
        out = zusage._quota_interrupted(self.con, now_ms=NOW)
        self.assertEqual([x["sid"] for x in out], ["sess_%02d" % n for n in range(8)], "最早中断的排前，≤8 条")

    def test_no_connection_returns_none(self):
        self.assertIsNone(zusage._quota_interrupted(None, now_ms=NOW))
        self.assertIsNone(zusage._quota_interrupted_safe(None))

    def test_drifted_schema_degrades_to_none(self):
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        con.executescript("create table session (id text primary key, title text, parent_id text,"
                          " time_created integer, time_updated integer);"
                          "create table message (id text primary key, session_id text, time_created integer,"
                          " time_updated integer, data text, sequence integer);")
        con.execute("insert into session values ('s','t',null,1,?)", (NOW,))
        self.assertIsNone(zusage._quota_interrupted_safe(con), "缺 last_outcome 列：按无字段降级，不抛")
        con.execute("drop table message")
        self.assertIsNone(zusage._quota_interrupted_safe(con), "缺 message 表同样降级")


class QuotaInterruptedSnapshotGateTests(unittest.TestCase):
    """门控与 all_projects 同款：桌面快照链带、lean / 远端子查询 / 默认调用不带。"""

    def setUp(self):
        zusage._PROJ_CACHE.clear()
        zusage._PROJ_WM.clear()
        zusage._AGG_CACHE.clear()
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SESSION_DDL + REST_DDL)
        now = int(time.time() * 1000)
        add_session(self.con, "sess_goal", updated=now)
        add_message(self.con, "sess_goal", "assistant", 1, limit_error(), at=now - 1000)
        self.addCleanup(self.con.close)

    def snap(self, **kw):
        proxy = mock.Mock(wraps=self.con)
        proxy.close = mock.Mock()
        with mock.patch.object(zusage, "connect", return_value=proxy), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                mock.patch.object(zusage, "_AGG_CACHE", {}), \
                mock.patch.object(zusage, "_scan_session_ids", return_value=[("sess_goal", 2000)]), \
                mock.patch.object(zusage, "_remote_setup", return_value=None):
            return zusage.snapshot("sess_goal", serve_con=proxy, **kw)

    def test_default_call_omits_and_flag_includes(self):
        self.assertNotIn("quota_interrupted", self.snap(), "CLI 报表 / MCP / 远端子查询不带")
        out = self.snap(include_quota_interrupted=True)["quota_interrupted"]
        self.assertEqual([x["sid"] for x in out], ["sess_goal"])
        self.assertEqual(out[0]["reset_at"], RESET_AT)

    def test_workbuddy_host_never_produces_the_field(self):
        """WorkBuddy 不支持自动续跑（维护者决定 2026-12-05）：snapshot 入口按宿主分流，走 wb_snapshot 提前返回，
        既不产出 quota_interrupted，也不跑这条会话库查询（ZCode 库形状的 SQL 打在 WorkBuddy 库上没有意义）。"""
        with mock.patch.object(zusage, "resolve_host", return_value=zusage.HOST_WORKBUDDY), \
                mock.patch.object(zusage, "wb_snapshot", return_value={"host": zusage.HOST_WORKBUDDY}) as wb, \
                mock.patch.object(zusage, "_quota_interrupted_safe") as qi:
            out = zusage.snapshot("sess_goal", include_quota_interrupted=True)
        wb.assert_called_once()
        qi.assert_not_called()
        self.assertNotIn("quota_interrupted", out)

    def test_degraded_source_omits_the_key_instead_of_emitting_null(self):
        """缺列（旧宿主库）时整帧照常、只是没有这个键——不发 null（渲染端按「来源不可用」处理）。"""
        drifted = sqlite3.connect(":memory:")
        drifted.row_factory = sqlite3.Row
        self.addCleanup(drifted.close)
        drifted.executescript(
            "create table session (id text primary key, title text, parent_id text, time_created integer,"
            " time_updated integer);"
            "create table message (id text primary key, session_id text, time_created integer,"
            " time_updated integer, data text, sequence integer);" + REST_DDL)
        proxy = mock.Mock(wraps=drifted)
        proxy.close = mock.Mock()
        with mock.patch.object(zusage, "connect", return_value=proxy), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                mock.patch.object(zusage, "_AGG_CACHE", {}), \
                mock.patch.object(zusage, "_scan_session_ids", return_value=[]), \
                mock.patch.object(zusage, "_remote_setup", return_value=None):
            snap = zusage.snapshot("", serve_con=proxy, include_quota_interrupted=True)
        self.assertNotIn("error", snap)
        self.assertNotIn("quota_interrupted", snap)

    def fresh(self):
        """一次性 json 路径会 close 自己建的连接：每次 connect 给一个 close 被兜住的代理，同一用例里连跑多帧。"""
        proxy = mock.Mock(wraps=self.con)
        proxy.close = mock.Mock()
        return proxy

    def frame(self, argv, env=None):
        out = io.StringIO()
        with mock.patch.object(zusage, "connect", side_effect=self.fresh), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 1}), \
                mock.patch.dict(os.environ, env or {}, clear=False), \
                mock.patch.object(zusage.sys, "stdout", out):
            zusage.main(argv)
        return json.loads(out.getvalue())

    def serve_frame(self, request):
        out = io.StringIO()
        with mock.patch.object(zusage, "connect", side_effect=self.fresh), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 1}), \
                mock.patch.object(zusage.sys, "stdout", out), \
                mock.patch.object(zusage.sys, "stdin", io.StringIO(request + "\n")):
            zusage.main(["serve"])
        return json.loads(out.getvalue())

    def test_desktop_frames_carry_the_field_and_lean_or_remote_frames_do_not(self):
        body = json.dumps({"sids": ["sess_goal"], "scopes": []})
        self.assertNotIn("error", self.frame(["json", body]))
        self.assertEqual([x["sid"] for x in self.frame(["json", body])["quota_interrupted"]], ["sess_goal"],
                         "常驻回退帧（一次性 json）携带")
        served = self.serve_frame(body)
        self.assertNotIn("error", served)
        self.assertEqual([x["sid"] for x in served["quota_interrupted"]], ["sess_goal"], "serve 常驻帧携带")
        lean = json.dumps({"sids": ["sess_goal"], "scopes": [], "lean": True})
        self.assertNotIn("quota_interrupted", self.serve_frame(lean), "手机中继 lean 链不带")
        self.assertNotIn("quota_interrupted", self.frame(["json", lean]))
        self.assertNotIn("quota_interrupted", self.frame(["json", "sess_goal"], {"ZUSAGE_REMOTE_CHILD": "1"}),
                         "远端子查询 stdout 契约不带")


if __name__ == "__main__":
    unittest.main()
