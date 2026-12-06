#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""quota-usage-details.md（git 历史） §5：本机工具 / MCP 调用记录账本（zusage.py tool-usage）。

覆盖易错边界：注册表精确分类（第三方同名绝不判官方）、(session_id, tool_call_id)
唯一 upsert、running 不进完成/失败合计、父子归并总量守恒（环/深度守卫）、草稿、
轮次序号、搜索转义、游标分页稳定、请求校验、趋势本机自然日分桶（含夏令时 23/25
小时）、只读契约（缺文件不新建 / 锁 / 缺表 / 缺列 / 字节不变）、10 万行性能与
EXPLAIN QUERY PLAN 索引断言。全部使用临时合成 SQLite，绝不触碰真实宿主库。

运行：python3 -B -m unittest tests/test_quota_tool_usage.py
"""
import contextlib
import hashlib
import io
import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tests.helpers.py_test_support import load_module  # noqa: E402

ZU = load_module("zusage_tool_usage", REPO / "zusage.py")

HOUR = 3600000
DAY = 24 * HOUR

SCHEMA = """
CREATE TABLE tool_usage (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT, trace_id TEXT,
    tool_call_id TEXT NOT NULL, tool_name TEXT NOT NULL, side_effect_scope TEXT,
    read_only INTEGER, destructive INTEGER, approval_status TEXT,
    status TEXT NOT NULL CHECK (status IN ('running','completed','error','cancelled')),
    started_at INTEGER NOT NULL, first_output_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, time_to_first_output_ms INTEGER, exit_code INTEGER,
    output_bytes INTEGER DEFAULT 0, stdout_bytes INTEGER DEFAULT 0, stderr_bytes INTEGER DEFAULT 0,
    truncated INTEGER DEFAULT 0, retry_count INTEGER DEFAULT 0, retryable INTEGER DEFAULT 0,
    cancelled_by_user INTEGER DEFAULT 0, error_type TEXT, error_code TEXT, error_message TEXT
);
CREATE UNIQUE INDEX tool_usage_session_call_idx ON tool_usage(session_id, tool_call_id);
CREATE INDEX tool_usage_started_tool_idx ON tool_usage(started_at, tool_name);
CREATE INDEX tool_usage_session_turn_idx ON tool_usage(session_id, turn_id);
CREATE TABLE session (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, workspace_id TEXT, parent_id TEXT,
    slug TEXT NOT NULL, directory TEXT NOT NULL, path TEXT, title TEXT NOT NULL,
    version TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
    task_type TEXT NOT NULL DEFAULT 'interactive', title_source TEXT NOT NULL DEFAULT 'first_input'
);
CREATE TABLE turn_usage (
    session_id TEXT NOT NULL, turn_id TEXT NOT NULL, trace_id TEXT, user_message_id TEXT,
    status TEXT NOT NULL, started_at INTEGER NOT NULL, PRIMARY KEY (session_id, turn_id)
);
"""
SESSION_SQL = ("INSERT INTO session (id, project_id, workspace_id, parent_id, slug, directory,"
               " path, title, version, time_created, time_updated, task_type, title_source)"
               " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
TURN_SQL = ("INSERT INTO turn_usage (session_id, turn_id, trace_id, user_message_id, status,"
            " started_at) VALUES (?,?,?,?,?,?)")
TOOL_SQL = ("INSERT INTO tool_usage (id, session_id, turn_id, trace_id, tool_call_id, tool_name,"
            " side_effect_scope, read_only, destructive, approval_status, status, started_at,"
            " first_output_at, completed_at, duration_ms, time_to_first_output_ms, exit_code,"
            " output_bytes, stdout_bytes, stderr_bytes, truncated, retry_count, retryable,"
            " cancelled_by_user, error_type, error_code, error_message)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")


def S(sid, directory="/work/proj", title=None, parent=None, task_type="interactive"):
    return (sid, "proj", None, parent, "slug-" + sid, directory, directory,
            title if title is not None else ("T " + sid), "1", 1000, 2000, task_type,
            "first_input")


def T(sid, turn, started):
    return (sid, turn, None, None, "done", started)


def U(uid, sid, name, started, status="completed", call=None, turn=None, duration=100, retry=0):
    return (uid, sid, turn, None, call or ("call-" + uid), name, None, None, None, None,
            status, started, None, None, duration, None, None, 0, 0, 0, 0, retry, 0, 0,
            None, None, None)


def local_day_start_ms(ms):
    d = datetime.fromtimestamp(ms // 1000).replace(hour=0, minute=0, second=0, microsecond=0)
    return int(round(d.timestamp() * 1000))


def local_hour_start_ms(ms):
    d = datetime.fromtimestamp(ms // 1000).replace(minute=0, second=0, microsecond=0)
    return int(round(d.timestamp() * 1000))


class ZuToolBase(unittest.TestCase):
    """公共隔离：宿主判定钉 zcode、config 双跳替身、DB_PATH 指向临时合成库。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = Path(self.tmp.name) / "db.sqlite"
        hc = mock.patch.object(ZU, "host_config", lambda: {})
        hc.start()
        self.addCleanup(hc.stop)
        env = mock.patch.dict(os.environ, {
            "ZUSAGE_HOST": "", "ZUSAGE_AGENT": "", "CODEBUDDY_PLUGIN_ROOT": "",
            "ZCODE_PLUGIN_ROOT": "", "ZCODE_SESSION_DB_PATH": "", "ZCODE_SESSION_DB": "",
        })
        env.start()
        self.addCleanup(env.stop)
        ZU.set_host(None)
        ZU.DB_PATH = str(self.db)

    def make_db(self, sessions=(), turns=(), tools=()):
        if self.db.exists():   # 同一用例内可重建第二个场景库
            self.db.unlink()
        con = sqlite3.connect(str(self.db))
        try:
            con.executescript(SCHEMA)
            con.executemany(SESSION_SQL, list(sessions))
            con.executemany(TURN_SQL, list(turns))
            con.executemany(TOOL_SQL, list(tools))
            con.commit()
        finally:
            con.close()

    def q(self, req):
        return ZU.tool_usage_json(req)


class RegistryTests(ZuToolBase):
    """§5.4 注册表：精确名单、第三方同名 candidate、kind=tool 排除普通工具。"""

    def test_mcp_nine_row_sample(self):
        now = int(time.time() * 1000)
        names = (["mcp__plugin_image-generation_image_generation__generate_image"] * 4
                 + ["mcp__plugin_video-generation_video_generation__generate_video"] * 4
                 + ["mcp__plugin_happyhorse-video_happyhorse_video__generate_happyhorse_video"])
        tools = [U("u%d" % i, "s1", n, now - i) for i, n in enumerate(names)]
        self.make_db(sessions=[S("s1")], tools=tools)
        env = self.q({"kind": "mcp", "view": "summary"})
        self.assertEqual(env["status"], "ready")
        self.assertEqual(env["data"]["byCategory"],
                         {"image-generation": 4, "video-generation": 4, "happyhorse-video": 1})
        self.assertEqual(env["data"]["candidateCalls"], 0)
        self.assertEqual(env["data"]["otherCalls"], 0)
        self.assertEqual(env["data"]["calls"], 9)
        cats = {c["id"]: c for c in env["categories"]}
        self.assertEqual(cats["image-generation"]["cls"], "official")
        self.assertEqual(cats["other"]["cls"], "other")
        self.assertEqual(cats["image-generation"]["en"], "AI image")

    def test_third_party_same_server_name_is_candidate(self):
        now = int(time.time() * 1000)
        tools = [
            U("u0", "s1", "mcp__myplugin_image_generation__foo", now),
            U("u1", "s1", "mcp__sites__x", now - 1),
            U("u2", "s1", "mcp__node_repl__js", now - 2),
            U("u3", "s1", "mcp__websites__crawl", now - 3),
            U("u4", "s1", "mcp__plugin_image-generation_image_generation__generate_image", now - 4),
        ]
        self.make_db(sessions=[S("s1")], tools=tools)
        env = self.q({"kind": "mcp", "view": "summary"})
        self.assertEqual(env["data"]["byCategory"],
                         {"image-generation": 1, "candidate": 2, "other": 2})
        self.assertEqual(env["data"]["candidateCalls"], 2)
        self.assertEqual(env["data"]["otherCalls"], 2)
        rows = self.q({"kind": "mcp", "view": "records"})["data"]["rows"]
        by_name = {r["rawToolName"]: r for r in rows}
        self.assertEqual(by_name["mcp__myplugin_image_generation__foo"]["official"], "candidate")
        self.assertEqual(by_name["mcp__sites__x"]["official"], "candidate")
        self.assertEqual(by_name["mcp__sites__x"]["transport"], "unknown")
        self.assertEqual(by_name["mcp__node_repl__js"]["categoryId"], "other")
        self.assertEqual(by_name["mcp__node_repl__js"]["official"], "not-official")
        self.assertEqual(by_name["mcp__websites__crawl"]["categoryId"], "other")
        self.assertEqual(by_name["mcp__plugin_image-generation_image_generation__generate_image"]["official"], "verified")
        self.assertEqual(by_name["mcp__plugin_image-generation_image_generation__generate_image"]["transport"], "stdio")
        official_only = self.q({"kind": "mcp", "view": "summary", "official": "official"})
        self.assertEqual(official_only["data"]["calls"], 1)
        candidate_only = self.q({"kind": "mcp", "view": "summary", "official": "candidate"})
        self.assertEqual(candidate_only["data"]["calls"], 2)

    def test_tool_registry_and_exclusions(self):
        now = int(time.time() * 1000)
        tools = [
            U("u0", "s1", "WebSearch", now),
            U("u1", "s1", "webReader", now - 1),
            U("u2", "s1", "zread", now - 2),
            U("u3", "s1", "Zread", now - 3),
            U("u4", "s1", "web_zread", now - 4),
            U("u5", "s1", "mcp__zread__fetch", now - 5),
            U("u6", "s1", "analyze_image", now - 6),
            U("u7", "s1", "search-prime", now - 7),
            U("u8", "s1", "Bash", now - 8),
            U("u9", "s1", "Read", now - 9),
        ]
        self.make_db(sessions=[S("s1")], tools=tools)
        env = self.q({"kind": "tool", "view": "summary"})
        self.assertEqual(env["data"]["byCategory"],
                         {"search-prime": 1, "web-reader": 1, "zread": 4, "candidate": 2})
        self.assertEqual(env["data"]["calls"], 8)   # Bash / Read 不进该账本
        self.assertEqual(env["data"]["candidateCalls"], 6)
        rows = self.q({"kind": "tool", "view": "records"})["data"]["rows"]
        self.assertFalse(any(r["rawToolName"] in ("Bash", "Read") for r in rows))
        cat = {r["rawToolName"]: r["categoryId"] for r in rows}
        self.assertEqual(cat["WebSearch"], "search-prime")
        self.assertEqual(cat["webReader"], "web-reader")
        self.assertEqual(cat["mcp__zread__fetch"], "zread")
        self.assertEqual(cat["search-prime"], "candidate")
        zread_row = [r for r in rows if r["rawToolName"] == "WebSearch"][0]
        self.assertEqual(zread_row["official"], "verified")
        self.assertEqual(zread_row["billing"], "unverified")
        only_zread = self.q({"kind": "tool", "view": "summary", "category": "zread"})
        self.assertEqual(only_zread["data"]["calls"], 4)
        no_other = self.q({"kind": "tool", "view": "records", "category": "other"})
        self.assertEqual(no_other["data"]["total"], 0)
        self.assertEqual(no_other["status"], "empty")

    def test_classify_boundary_matrix(self):
        self.assertEqual(ZU._tool_classify("mcp", "mcp__plugin_image-search_image_search__a")[0], "image-search")
        self.assertEqual(ZU._tool_classify("mcp", "mcp__plugin_document-skills_image_search__a")[0], "image-search")
        self.assertEqual(ZU._tool_classify("mcp", "mcp__x_image_generation__a")[1], "candidate")
        self.assertEqual(ZU._tool_classify("mcp", "mcp__happyhorse_video__a")[1], "candidate")
        self.assertEqual(ZU._tool_classify("mcp", "mcp__mysites__a")[1], "other")
        self.assertEqual(ZU._tool_mcp_namespace("mcp__bare"), "bare")
        self.assertEqual(ZU._tool_transport("mcp", "mcp__plugin_zcode-site_sites__deploy"), "stdio")
        self.assertEqual(ZU._tool_transport("mcp", "mcp__node_repl__js"), "unknown")
        self.assertEqual(ZU._tool_transport("tool", "WebSearch"), "unknown")


class LedgerSemanticsTests(ZuToolBase):
    """去重 / 状态语义 / 会话父子 / 轮次。"""

    def test_unique_pair_and_upsert_counts_once(self):
        now = int(time.time() * 1000)
        con = sqlite3.connect(str(self.db))
        con.executescript(SCHEMA)
        con.execute(SESSION_SQL, S("s1"))
        row = U("u0", "s1", "WebSearch", now, call="call-1", retry=5)
        con.execute(TOOL_SQL, row)
        with self.assertRaises(sqlite3.IntegrityError):
            con.execute(TOOL_SQL, U("u1", "s1", "WebSearch", now, call="call-1"))
        con.execute("INSERT OR REPLACE INTO tool_usage VALUES (" + ",".join(["?"] * 27) + ")",
                    U("u1", "s1", "WebSearch", now, call="call-1", retry=5))
        con.commit()
        con.close()
        env = self.q({"kind": "tool", "view": "summary"})
        self.assertEqual(env["data"]["calls"], 1)   # retry_count 不叠加
        self.assertEqual(env["data"]["byStatus"]["completed"], 1)

    def test_running_separate_and_attempts(self):
        now = int(time.time() * 1000)
        tools = [U("u%d" % i, "s1", "WebSearch", now - i, st) for i, st in
                 enumerate(["completed", "completed", "error", "cancelled", "running"])]
        self.make_db(sessions=[S("s1")], tools=tools)
        env = self.q({"kind": "tool", "view": "summary"})
        d = env["data"]
        self.assertEqual(d["calls"], 5)             # error/cancelled 也计调用尝试
        self.assertEqual(d["running"], 1)
        self.assertEqual(d["byStatus"], {"completed": 2, "error": 1, "cancelled": 1, "running": 1})
        status_filter = self.q({"kind": "tool", "view": "records", "status": "running"})
        self.assertEqual(status_filter["data"]["total"], 1)
        self.assertEqual(status_filter["data"]["rows"][0]["status"], "running")

    def test_merge_parent_conserves_totals(self):
        now = int(time.time() * 1000)
        sessions = [S("root", title="Root"), S("c1", parent="root", task_type="subagent_child"),
                    S("c2", parent="c1", task_type="workflow_child")]
        tools = ([U("r%d" % i, "root", "WebSearch", now - i) for i in range(3)]
                 + [U("c%d" % i, "c1", "WebSearch", now - 10 - i) for i in range(2)]
                 + [U("g0", "c2", "WebSearch", now - 20)])
        self.make_db(sessions=sessions, tools=tools)
        calls = self.q({"kind": "tool", "view": "summary"})["data"]["calls"]
        self.assertEqual(calls, 6)
        parent = self.q({"kind": "tool", "view": "ranking", "dim": "session", "merge": "parent"})
        self.assertEqual(len(parent["data"]["rows"]), 1)
        row = parent["data"]["rows"][0]
        self.assertEqual(row["key"], "root")
        self.assertEqual(row["calls"], 6)
        self.assertEqual(row["sessions"], 3)
        self.assertEqual(row["kind"], "main")
        self.assertEqual(sum(r["calls"] for r in parent["data"]["rows"])
                         + parent["data"]["unlinked"]["calls"], calls)
        mine = self.q({"kind": "tool", "view": "ranking", "dim": "session", "merge": "self"})
        self.assertEqual(sorted(r["calls"] for r in mine["data"]["rows"]), [1, 2, 3])
        self.assertEqual(sum(r["calls"] for r in mine["data"]["rows"])
                         + mine["data"]["unlinked"]["calls"], calls)

    def test_cycle_and_depth_guards(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("a", parent="b"), S("b", parent="a")],
                     tools=[U("u0", "a", "WebSearch", now), U("u1", "a", "WebSearch", now - 1),
                            U("u2", "b", "WebSearch", now - 2)])
        env = self.q({"kind": "tool", "view": "ranking", "dim": "session", "merge": "parent"})
        self.assertEqual(sum(r["calls"] for r in env["data"]["rows"])
                         + env["data"]["unlinked"]["calls"], 3)
        chain = [S("s%d" % i, parent=("s%d" % (i - 1)) if i else None) for i in range(20)]
        self.make_db(sessions=chain,
                     tools=[U("d0", "s19", "WebSearch", now), U("d1", "s19", "WebSearch", now - 1)])
        env2 = self.q({"kind": "tool", "view": "ranking", "dim": "session", "merge": "parent"})
        self.assertEqual(env2["status"], "ready")
        self.assertEqual(sum(r["calls"] for r in env2["data"]["rows"])
                         + env2["data"]["unlinked"]["calls"], 2)   # 深度 16 截断，守恒不破

    def test_deleted_session_unlinked(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("sess_1"), S("s1"), S("sess_child", parent="sess_1", task_type="subagent_child")],
                     tools=[
                         U("u0", "ghost", "WebSearch", now),
                         U("u1", "s1", "WebSearch", now - 1),
                         U("u2", "sess_1", "WebSearch", now - 2),
                         U("u3", "sess_child", "WebSearch", now - 3),
                     ])
        env = self.q({"kind": "tool", "view": "summary"})
        self.assertEqual(env["status"], "partial")
        self.assertEqual(env["data"]["unlinkedCalls"], 1)
        self.assertEqual(env["data"]["unlinkedSessions"], 1)
        self.assertEqual(env["data"]["sessions"], 3)
        rank = self.q({"kind": "tool", "view": "ranking", "dim": "session"})
        self.assertEqual(rank["data"]["unlinked"], {"calls": 1, "sessions": 1})
        self.assertEqual(sum(r["calls"] for r in rank["data"]["rows"])
                         + rank["data"]["unlinked"]["calls"], 4)
        rec = self.q({"kind": "tool", "view": "records"})
        self.assertEqual(rec["status"], "partial")   # 页内含未挂会话行
        ghost = [r for r in rec["data"]["rows"] if r["sessionId"] == "ghost"][0]
        self.assertTrue(ghost["sessionDeleted"])
        self.assertIsNone(ghost["sessionTitle"])
        self.assertIsNone(ghost["agentKind"])
        self.assertEqual(ghost["status"], "completed")
        self.assertFalse(ghost["canLocate"])
        self.assertEqual(ghost["locateReason"], "session_deleted")
        self.assertIsNone(ghost["locateSessionId"])
        bad_id = [r for r in rec["data"]["rows"] if r["sessionId"] == "s1"][0]
        self.assertFalse(bad_id["sessionDeleted"])
        self.assertFalse(bad_id["draft"])
        self.assertFalse(bad_id["canLocate"])
        self.assertEqual(bad_id["locateReason"], "invalid_session_id")
        self.assertIsNone(bad_id["locateSessionId"])
        live = [r for r in rec["data"]["rows"] if r["sessionId"] == "sess_1"][0]
        self.assertTrue(live["canLocate"])
        self.assertIsNone(live["locateReason"])
        self.assertEqual(live["locateSessionId"], "sess_1")
        child = [r for r in rec["data"]["rows"] if r["sessionId"] == "sess_child"][0]
        self.assertTrue(child["canLocate"])
        self.assertIsNone(child["locateReason"])
        self.assertEqual(child["locateSessionId"], "sess_1")

    def test_draft_and_agent_kinds(self):
        home = str(Path(self.tmp.name))
        draft_dir = home + "/.zcode/workspace/draft-abc"
        sessions = [
            S("d1", directory=draft_dir),
            S("d2", directory=draft_dir, parent="main1"),
            S("main1", directory="/work/proj"),
            S("f1", parent="main1", task_type="fork"),
            S("w1", parent="main1", task_type="workflow_child"),
            S("sc", parent="main1", task_type="selection_side_chat"),
        ]
        now = int(time.time() * 1000)
        tools = [U("u%d" % i, s[0], "WebSearch", now - i) for i, s in enumerate(sessions)]
        self.make_db(sessions=sessions, tools=tools)
        envp = mock.patch.dict(os.environ, {"HOME": home, "USERPROFILE": home})
        envp.start()
        self.addCleanup(envp.stop)
        rows = {r["sessionId"]: r for r in self.q({"kind": "tool", "view": "records"})["data"]["rows"]}
        self.assertTrue(rows["d1"]["draft"])
        self.assertFalse(rows["d2"]["draft"])
        self.assertFalse(rows["main1"]["draft"])
        self.assertEqual(rows["main1"]["agentKind"], "main")
        self.assertEqual(rows["f1"]["agentKind"], "subagent")
        self.assertEqual(rows["w1"]["agentKind"], "workflow")
        self.assertEqual(rows["sc"]["agentKind"], "subagent")
        self.assertEqual(rows["f1"]["sessionKind"], "fork")
        agent_rank = self.q({"kind": "tool", "view": "ranking", "dim": "agent"})
        kinds = {r["key"]: r["calls"] for r in agent_rank["data"]["rows"]}
        self.assertEqual(kinds, {"main": 2, "subagent": 3, "workflow": 1})

    def test_turn_number_ordinal_and_missing(self):
        now = int(time.time() * 1000)
        turns = [T("s1", "t_a", now - 3000), T("s1", "t_b", now - 1000), T("s1", "t_c", now - 2000)]
        tools = [U("u0", "s1", "WebSearch", now, turn="t_a"),
                 U("u1", "s1", "WebSearch", now - 1, turn="t_missing"),
                 U("u2", "s1", "WebSearch", now - 2, turn=None)]
        self.make_db(sessions=[S("s1")], turns=turns, tools=tools)
        rows = {r["id"]: r for r in self.q({"kind": "tool", "view": "records"})["data"]["rows"]}
        self.assertEqual(rows["u0"]["turnNumber"], 1)   # 按 started_at 升序：t_a,t_c,t_b
        self.assertIsNone(rows["u1"]["turnNumber"])
        self.assertIsNone(rows["u2"]["turnNumber"])

    def test_project_key_opaque_and_filter(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("s1", directory="/work/alpha"), S("s2", directory="/work/beta")],
                     tools=[U("u0", "s1", "WebSearch", now), U("u1", "s2", "WebSearch", now - 1)])
        rows = self.q({"kind": "tool", "view": "records"})["data"]["rows"]
        self.assertNotIn("/work", json.dumps(rows))
        key_alpha = rows[0]["projectKey"] if rows[0]["projectTitle"] == "alpha" else rows[1]["projectKey"]
        self.assertRegex(key_alpha, r"^[0-9a-f]{12}$")
        self.assertEqual(rows[0]["projectTitle"], "alpha")
        env = self.q({"kind": "tool", "view": "summary", "project": key_alpha})
        self.assertEqual(env["data"]["calls"], 1)
        self.assertEqual(env["data"]["sessions"], 1)
        env_rank = self.q({"kind": "tool", "view": "ranking", "dim": "project"})
        self.assertEqual(len(env_rank["data"]["rows"]), 2)
        self.assertEqual(env_rank["data"]["rows"][0]["kind"], "project")

    def test_session_filter_and_records_fields(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("session_aaa1"), S("session_bbb2")],
                     tools=[U("u0", "session_aaa1", "WebSearch", now, turn="t1", duration=55),
                            U("u1", "session_bbb2", "WebSearch", now - 1)])
        env = self.q({"kind": "tool", "view": "records", "session": "session_aaa"})
        self.assertEqual(env["data"]["total"], 1)
        row = env["data"]["rows"][0]
        self.assertEqual(row["durationMs"], 55)
        self.assertEqual(row["rootSessionId"], "session_aaa1")
        self.assertEqual(row["parentSessionId"], None)


class SearchPaginationTests(ZuToolBase):
    """搜索转义与游标分页稳定。"""

    def test_search_escaping(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("s1", title="100% done")],
                     tools=[U("u0", "s1", "mcp__a%b__t", now),
                            U("u1", "s1", "mcp__aXb__t", now - 1),
                            U("u2", "s1", "mcp__a_b__t", now - 2),
                            U("u3", "s1", "WebSearch", now - 3)])
        self.assertEqual(self.q({"kind": "mcp", "view": "records", "q": "a%b"})["data"]["total"], 1)
        self.assertEqual(self.q({"kind": "mcp", "view": "records", "q": "a_b"})["data"]["total"], 1)
        self.assertEqual(self.q({"kind": "tool", "view": "records", "q": "100%"})["data"]["total"], 1)
        self.assertEqual(self.q({"kind": "mcp", "view": "records", "q": "s1"})["data"]["total"], 3)
        self.assertEqual(self.q({"kind": "tool", "view": "records", "q": "%"})["data"]["total"], 1)

    def test_pagination_stable_across_equal_timestamps(self):
        ts = 1700000000000
        self.make_db(sessions=[S("s1")],
                     tools=[U("tu%02d" % i, "s1", "WebSearch", ts) for i in range(1, 46)])
        seen, cursor, pages = [], None, 0
        while True:
            env = self.q({"kind": "tool", "view": "records", "limit": 20,
                          **({"cursor": cursor} if cursor else {})})
            self.assertEqual(env["data"]["total"], 45)   # total 与页无关
            seen.extend(r["id"] for r in env["data"]["rows"])
            pages += 1
            cursor = env["data"]["nextCursor"]
            if cursor is None or pages > 10:
                break
        self.assertEqual(sorted(seen), sorted("tu%02d" % i for i in range(1, 46)))
        self.assertEqual(len(seen), len(set(seen)))       # 不重不漏
        self.assertEqual(pages, 3)                        # 20 + 20 + 5
        env = self.q({"kind": "tool", "view": "records", "limit": 20})
        self.assertEqual([r["id"] for r in env["data"]["rows"][:2]], ["tu45", "tu44"])   # 同刻 → id DESC

    def test_filter_with_stale_cursor_respects_filters(self):
        ts = 1700000000000
        tools = [U("u%d" % i, "s1", "WebSearch", ts - i, ["completed", "error"][i % 2])
                 for i in range(6)]
        self.make_db(sessions=[S("s1")], tools=tools)
        first = self.q({"kind": "tool", "view": "records", "limit": 20})
        cur = first["data"]["rows"][1]
        env = self.q({"kind": "tool", "view": "records", "limit": 20, "status": "error",
                      "cursor": {"t": cur["timestampMs"], "id": cur["id"]}})
        self.assertTrue(all(r["status"] == "error" for r in env["data"]["rows"]))
        self.assertTrue(all(r["timestampMs"] <= cur["timestampMs"] for r in env["data"]["rows"]))


class ValidationTests(ZuToolBase):
    """§5.2 请求校验与 CLI 退出码。"""

    def bad(self, req):
        env = self.q(req)
        self.assertFalse(env["ok"], req)
        self.assertEqual(env["status"], "unavailable", req)
        self.assertEqual(env["reason"], "bad_request", req)

    def test_enum_and_type_validation(self):
        self.make_db(sessions=[S("s1")], tools=[U("u0", "s1", "WebSearch", int(time.time() * 1000))])
        for req in (
            {"kind": "weird"}, {"view": "nope"}, {"limit": 30}, {"rankLimit": 21},
            {"q": "x" * 121}, {"category": "x" * 65}, {"session": "x" * 129}, {"project": "x" * 65},
            {"fromMs": "x"}, {"fromMs": True}, {"fromMs": -1}, {"toMs": -5},
            {"fromMs": 10, "toMs": 5}, {"offset": -1}, {"offset": 1.5},
            {"cursor": {"t": 1}}, {"cursor": {"t": "x", "id": "a"}}, {"cursor": {"t": 1, "id": "a", "z": 0}},
            {"nope": 1}, {"v": 2}, {"v": "1"}, {"status": "x"}, {"agent": "x"},
            {"official": "x"}, {"dim": "x"}, {"merge": "x"},
            {"fromMs": 1000, "toMs": 1000 + 401 * DAY},
        ):
            self.bad(req)
        ok = self.q({"limit": 50, "rankLimit": 100, "status": "all", "agent": "all",
                     "official": "all", "fromMs": 1000, "toMs": 1000 + 400 * DAY})
        self.assertNotEqual(ok["reason"], "bad_request")

    def test_cli_exit_codes_and_stdout_purity(self):
        self.make_db(sessions=[S("s1")], tools=[U("u0", "s1", "WebSearch", int(time.time() * 1000))])
        payload = json.dumps({"kind": "tool", "view": "summary"})
        code, out, err = self.cli(payload)
        self.assertEqual(code, 0)
        self.assertEqual(len(out.strip().splitlines()), 1)
        env = json.loads(out.strip())
        self.assertEqual(env["v"], 1)
        self.assertTrue(env["ok"])
        self.assertEqual(env["data"]["calls"], 1)
        for arg in (None, "", "   ", "not json", "[1,2]"):
            code, out, err = self.cli(arg)
            self.assertNotEqual(code, 0, arg)
            self.assertEqual(out, "")
        big = json.dumps({"q": "x" * 5000})
        code, out, err = self.cli(big)
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out.strip())["reason"], "bad_request")

    def cli(self, arg):
        out, err = io.StringIO(), io.StringIO()
        argv = ["tool-usage"] + ([arg] if arg is not None else [])
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = ZU.main(argv)
        return code, out.getvalue(), err.getvalue()

    def test_workbuddy_host_unsupported(self):
        self.make_db(sessions=[S("s1")], tools=[U("u0", "s1", "WebSearch", int(time.time() * 1000))])
        with mock.patch.dict(os.environ, {"ZUSAGE_HOST": "workbuddy"}):
            env = self.q({"kind": "tool", "view": "summary"})
            self.assertFalse(env["ok"])
            self.assertEqual(env["reason"], "unsupported_host")
            self.assertEqual(env["status"], "unavailable")
            code, out, _ = self.cli(json.dumps({"kind": "tool", "view": "summary"}))
            self.assertEqual(code, 0)
            self.assertEqual(json.loads(out.strip())["reason"], "unsupported_host")
        env = self.q({"kind": "tool", "view": "summary"})
        self.assertTrue(env["ok"])


class TrendTests(ZuToolBase):
    """趋势：本机自然日/小时折叠、状态判定、钳制、全轴无缺口。"""

    def test_day_folding_and_bucket_selection(self):
        now = int(time.time() * 1000)
        base = local_day_start_ms(now)
        noon = base + 12 * HOUR - 60000
        self.make_db(sessions=[S("s1")],
                     tools=[U("u0", "s1", "WebSearch", noon),
                            U("u1", "s1", "webReader", base + DAY + 2 * HOUR),
                            U("u2", "s1", "WebSearch", base + 2 * HOUR)])
        env = self.q({"kind": "tool", "view": "trend", "fromMs": base,
                      "toMs": base + 3 * DAY, "category": ""})
        self.assertEqual(env["data"]["bucket"], "day")
        pts = env["data"]["points"]
        self.assertEqual(pts[0]["startMs"], base)
        day0 = [p for p in pts if p["startMs"] == base][0]
        self.assertEqual(day0["total"], 2)
        self.assertEqual(day0["byCategory"], {"search-prime": 2})
        day1 = [p for p in pts if p["startMs"] == base + DAY][0]
        self.assertEqual(day1["total"], 1)
        self.assertEqual(sum(p["total"] for p in pts), 3)
        self.assertEqual(env["data"]["clamped"], False)
        hour_env = self.q({"kind": "tool", "view": "trend", "fromMs": base, "toMs": base + 3 * HOUR})
        self.assertEqual(hour_env["data"]["bucket"], "hour")
        self.assertEqual(len(hour_env["data"]["points"]), 3)
        self.assertEqual(hour_env["data"]["points"][0]["startMs"], base)
        self.assertEqual(hour_env["data"]["points"][0]["total"], 0)
        self.assertEqual(hour_env["data"]["points"][1]["total"], 0)
        self.assertEqual(hour_env["data"]["points"][2]["total"], 1)   # u2 落在 [base+2h, base+3h)

    def test_states_missing_explicit_zero_partial(self):
        now = int(time.time() * 1000)
        yest = local_day_start_ms(now) - DAY
        first_row = yest + 10 * HOUR
        self.make_db(sessions=[S("s1")], tools=[U("u0", "s1", "WebSearch", first_row)])
        env = self.q({"kind": "tool", "view": "trend", "fromMs": yest + 6 * HOUR,
                      "toMs": yest + 14 * HOUR})
        states = {p["startMs"]: p["state"] for p in env["data"]["points"]}
        self.assertEqual(states[yest + 6 * HOUR], "missing")
        self.assertEqual(states[yest + 9 * HOUR], "missing")
        self.assertEqual(states[yest + 10 * HOUR], "observed")
        self.assertEqual(states[yest + 11 * HOUR], "explicit-zero")
        self.assertEqual(states[yest + 13 * HOUR], "explicit-zero")
        env2 = self.q({"kind": "tool", "view": "trend", "fromMs": now - 2 * HOUR,
                       "toMs": now + 2 * HOUR})
        self.assertTrue(any(p["state"] == "partial" for p in env2["data"]["points"]))
        self.assertEqual(env2["status"], "partial")

    def test_clamp_and_full_axis(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("s1")], tools=[U("u0", "s1", "WebSearch", now - 3600000)])
        env = self.q({"kind": "tool", "view": "trend", "fromMs": now - 100 * DAY, "toMs": now})
        self.assertTrue(env["data"]["clamped"])
        self.assertEqual(env["range"]["toMs"], now)
        self.assertAlmostEqual(env["range"]["fromMs"], now - 30 * DAY, delta=2000)
        pts = env["data"]["points"]
        self.assertLessEqual(len(pts), 32)
        for a, b in zip(pts, pts[1:]):
            self.assertEqual(a["endMs"], b["startMs"])
        self.assertLessEqual(pts[0]["startMs"], env["range"]["fromMs"])
        self.assertGreaterEqual(pts[-1]["endMs"], now)
        self.assertEqual(sum(p["total"] for p in pts), 1)
        unbounded = self.q({"kind": "tool", "view": "trend"})
        self.assertFalse(unbounded["data"]["clamped"], "fromMs 缺省的默认窗口不是「被截断」")
        self.assertAlmostEqual(unbounded["range"]["toMs"], now, delta=2000)
        self.assertAlmostEqual(unbounded["range"]["fromMs"], now - 30 * DAY, delta=2000)

    def test_coverage_and_tz_reported(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("s1")],
                     tools=[U("u0", "s1", "WebSearch", now - 86400000),
                            U("u1", "s1", "WebSearch", now - 60)])
        env = self.q({"kind": "tool", "view": "trend", "fromMs": now - 3 * DAY, "toMs": now})
        self.assertEqual(env["coverage"]["firstMs"], now - 86400000)
        self.assertEqual(env["coverage"]["lastMs"], now - 60)
        self.assertTrue(env["data"]["tzName"])


@unittest.skipUnless(hasattr(time, "tzset") and os.name == "posix", "POSIX tzset only")
class TrendDstTests(ZuToolBase):
    """夏令时 23/25 小时自然日正确折叠（America/New_York 2026 年换制日）。"""

    def set_tz(self, tz):
        old = os.environ.get("TZ")
        os.environ["TZ"] = tz
        time.tzset()
        self.addCleanup(self._restore_tz, old)

    @staticmethod
    def _restore_tz(old):
        if old is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = old
        time.tzset()

    def utc_ms(self, *args):
        return int(round(datetime(*args, tzinfo=timezone.utc).timestamp() * 1000))

    def test_fall_back_25h_day(self):
        self.set_tz("America/New_York")
        first = self.utc_ms(2026, 11, 1, 5, 30)    # 01:30 EDT（回拨前）
        second = self.utc_ms(2026, 11, 1, 6, 30)   # 01:30 EST（回拨后第二次）
        self.make_db(sessions=[S("s1")],
                     tools=[U("u0", "s1", "WebSearch", first), U("u1", "s1", "WebSearch", second)])
        env = self.q({"kind": "tool", "view": "trend", "fromMs": self.utc_ms(2026, 10, 31, 4),
                      "toMs": self.utc_ms(2026, 11, 2, 5)})
        self.assertEqual(env["data"]["bucket"], "day")
        pts = env["data"]["points"]
        the_day = [p for p in pts if datetime.fromtimestamp(p["startMs"] // 1000).date() == date(2026, 11, 1)]
        self.assertEqual(len(the_day), 1)
        self.assertEqual(the_day[0]["total"], 2)
        self.assertEqual(the_day[0]["endMs"] - the_day[0]["startMs"], 25 * HOUR)
        self.assertEqual(sum(p["total"] for p in pts), 2)

    def test_spring_forward_23h_day(self):
        self.set_tz("America/New_York")
        at_two = self.utc_ms(2026, 3, 8, 7, 0)     # 02:00 EST → 03:00 EDT 跳变点
        self.make_db(sessions=[S("s1")], tools=[U("u0", "s1", "WebSearch", at_two)])
        env = self.q({"kind": "tool", "view": "trend", "fromMs": self.utc_ms(2026, 3, 7, 5),
                      "toMs": self.utc_ms(2026, 3, 9, 4)})
        pts = env["data"]["points"]
        the_day = [p for p in pts if datetime.fromtimestamp(p["startMs"] // 1000).date() == date(2026, 3, 8)]
        self.assertEqual(len(the_day), 1)
        self.assertEqual(the_day[0]["endMs"] - the_day[0]["startMs"], 23 * HOUR)
        self.assertEqual(the_day[0]["total"], 1)

    def test_hour_axis_conserves_across_fall_back(self):
        self.set_tz("America/New_York")
        first = self.utc_ms(2026, 11, 1, 5, 30)
        second = self.utc_ms(2026, 11, 1, 6, 30)
        self.make_db(sessions=[S("s1")],
                     tools=[U("u0", "s1", "webReader", first), U("u1", "s1", "webReader", second)])
        env = self.q({"kind": "tool", "view": "trend", "fromMs": self.utc_ms(2026, 11, 1, 4),
                      "toMs": self.utc_ms(2026, 11, 2, 5)})   # 本地整个 11-01（25 实际小时）
        self.assertEqual(env["data"]["bucket"], "hour")
        pts = env["data"]["points"]
        self.assertEqual(len(pts), 24)              # 墙钟 24 小时轴覆盖 25 实际小时
        for a, b in zip(pts, pts[1:]):
            self.assertEqual(a["endMs"], b["startMs"])
        self.assertEqual(sum(p["total"] for p in pts), 2)   # 两次 01:xx 都折进轴内，不丢不重


class ReadOnlyTests(ZuToolBase):
    """只读契约：缺文件不新建、锁、缺表、缺列、字节不变、无 side 文件。"""

    def test_missing_db_not_created(self):
        env = self.q({"kind": "tool", "view": "records"})
        self.assertFalse(env["ok"])
        self.assertEqual(env["reason"], "db_missing")
        self.assertEqual(env["status"], "unavailable")
        self.assertFalse(self.db.exists())
        caps = self.q({"view": "capabilities"})
        self.assertTrue(caps["ok"])
        self.assertFalse(caps["data"]["db"]["present"])
        self.assertEqual(caps["data"]["db"]["hasToolUsage"], False)
        self.assertIsNone(caps["data"]["firstMs"])
        self.assertIsNone(caps["coverage"]["firstMs"])

    def test_locked_db(self):
        self.make_db(sessions=[S("s1")], tools=[U("u0", "s1", "WebSearch", int(time.time() * 1000))])
        holder = sqlite3.connect(str(self.db))
        self.addCleanup(holder.close)
        holder.execute("BEGIN EXCLUSIVE")
        holder.execute("CREATE TABLE IF NOT EXISTS _lock_hold (x)")
        env = self.q({"kind": "tool", "view": "records"})
        holder.execute("ROLLBACK")
        self.assertEqual(env["reason"], "db_locked")
        self.assertFalse(env["ok"])

    def test_missing_tables(self):
        con = sqlite3.connect(str(self.db))
        con.executescript("""
            CREATE TABLE session (
                id TEXT PRIMARY KEY, project_id TEXT NOT NULL, workspace_id TEXT, parent_id TEXT,
                slug TEXT NOT NULL, directory TEXT NOT NULL, path TEXT, title TEXT NOT NULL,
                version TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
                task_type TEXT NOT NULL DEFAULT 'interactive', title_source TEXT NOT NULL DEFAULT 'first_input'
            );
            CREATE TABLE turn_usage (
                session_id TEXT NOT NULL, turn_id TEXT NOT NULL, trace_id TEXT, user_message_id TEXT,
                status TEXT NOT NULL, started_at INTEGER NOT NULL, PRIMARY KEY (session_id, turn_id)
            );
        """)
        con.commit()
        con.close()
        env = self.q({"kind": "tool", "view": "records"})
        self.assertEqual(env["reason"], "no_table")
        caps = self.q({"view": "capabilities"})
        self.assertTrue(caps["ok"])
        self.assertFalse(caps["data"]["db"]["hasToolUsage"])
        self.assertTrue(caps["data"]["db"]["hasSession"])
        self.assertEqual(caps["status"], "empty")

    def test_missing_column(self):
        con = sqlite3.connect(str(self.db))
        con.executescript(SCHEMA.replace(" duration_ms INTEGER,", ""))
        con.commit()
        con.close()
        env = self.q({"kind": "tool", "view": "records"})
        self.assertEqual(env["reason"], "schema_changed")

    def test_bytes_unchanged_no_side_files(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("s1", title="标题会话")],
                     turns=[T("s1", "t1", now - 5000)],
                     tools=[U("u0", "s1", "WebSearch", now - 1000),
                            U("u1", "s1",
                              "mcp__plugin_image-generation_image_generation__generate_image",
                              now - 2000)])
        before = hashlib.sha256(self.db.read_bytes()).hexdigest()
        for view in ("capabilities", "records", "summary", "ranking", "trend"):
            env = self.q({"kind": "mcp", "view": view, "q": "标题"})
            self.assertIn(env["status"], ("ready", "empty", "partial"))
        after = hashlib.sha256(self.db.read_bytes()).hexdigest()
        self.assertEqual(before, after)
        siblings = sorted(p.name for p in self.db.parent.iterdir())
        self.assertEqual(siblings, ["db.sqlite"])


class _TracedCon(object):
    """转发代理：记录产品发出的 (sql, params)，供 EXPLAIN QUERY PLAN 断言。"""

    def __init__(self, con, log):
        object.__setattr__(self, "_con", con)
        object.__setattr__(self, "_log", log)

    def execute(self, sql, params=()):
        if isinstance(sql, str) and "tool_usage" in sql:
            self._log.append((sql, params if isinstance(params, (list, tuple)) else ()))
        return self._con.execute(sql, params)

    def __getattr__(self, name):
        return getattr(object.__getattribute__(self, "_con"), name)

    def __setattr__(self, name, value):
        setattr(object.__getattribute__(self, "_con"), name, value)


class PerfAndPlanTests(unittest.TestCase):
    """10 万行性能样本（p95 目标 <500ms / 视图）与索引使用断言。"""

    ROWS = 100000

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.db = Path(cls.tmp.name) / "perf.sqlite"
        cls.now = int(time.time() * 1000)
        con = sqlite3.connect(str(cls.db))
        con.executescript(SCHEMA)
        names = ["WebSearch", "webReader", "zread", "analyze_image", "web_fetch",
                 "Bash", "Read",
                 "mcp__plugin_image-generation_image_generation__generate_image",
                 "mcp__plugin_video-generation_video_generation__generate_video",
                 "mcp__plugin_happyhorse-video_happyhorse_video__generate_happyhorse_video",
                 "mcp__plugin_image-search_image_search__search_image",
                 "mcp__node_repl__js",
                 "mcp__myplugin_image_generation__x"]
        statuses = ["completed"] * 7 + ["error", "cancelled", "running"]
        span = 60 * DAY
        tools = []
        for i in range(cls.ROWS):
            tools.append(("t%07d" % i, "sess_%03d" % (i % 400), None, None, "c%07d" % i,
                          names[i % len(names)], None, None, None, None,
                          statuses[i % len(statuses)],
                          cls.now - (i * 51347) % span, None, None, 100 + i % 500, None, 0,
                          0, 0, 0, 0, i % 3, 0, 0, None, None, None))
        sessions = [S("sess_%03d" % i, directory="/perf/proj%d" % (i % 20)) for i in range(400)]
        con.executemany(SESSION_SQL, sessions)
        con.executemany(TOOL_SQL, tools)
        con.commit()
        con.close()
        hc = mock.patch.object(ZU, "host_config", lambda: {})
        hc.start()
        cls.addClassCleanup(hc.stop)
        env = mock.patch.dict(os.environ, {"ZUSAGE_HOST": "", "ZUSAGE_AGENT": "",
                                           "CODEBUDDY_PLUGIN_ROOT": "", "ZCODE_PLUGIN_ROOT": ""})
        env.start()
        cls.addClassCleanup(env.stop)
        ZU.set_host(None)
        ZU.DB_PATH = str(cls.db)

    @classmethod
    def traced_call(cls, req):
        log = []
        orig = sqlite3.connect

        def traced(*a, **k):
            return _TracedCon(orig(*a, **k), log)
        with mock.patch.object(sqlite3, "connect", traced):
            t0 = time.perf_counter()
            env = ZU.tool_usage_json(req)
            elapsed = time.perf_counter() - t0
        return env, elapsed, log

    def test_views_under_500ms(self):
        timings = {}
        reqs = [
            ("capabilities", {"kind": "mcp", "view": "capabilities"}),
            ("records", {"kind": "mcp", "view": "records", "limit": 50}),
            ("records-range", {"kind": "tool", "view": "records", "limit": 50,
                               "fromMs": self.now - 7 * DAY, "toMs": self.now}),
            ("summary", {"kind": "mcp", "view": "summary"}),
            ("ranking-session", {"kind": "mcp", "view": "ranking", "dim": "session",
                                 "merge": "parent", "rankLimit": 50}),
            ("ranking-tool", {"kind": "tool", "view": "ranking", "dim": "tool", "rankLimit": 50}),
            ("trend", {"kind": "mcp", "view": "trend"}),
            ("trend-hour", {"kind": "tool", "view": "trend", "fromMs": self.now - 12 * HOUR,
                            "toMs": self.now}),
        ]
        for name, req in reqs:
            # 与 test_usage_detail 页延迟门同族（cfb99c13）：单拍测量在 CI 载荷 / 同机并行任务下只有
            # 向上偏置，每视图至多两拍取较小者——0.5s 门下的数倍真劣化两拍都超照样红，单拍抖动
            # （含每视图首次查询的计划冷拍）由第二拍消化，门值不动。
            best, env = None, None
            for _attempt in (0, 1):
                env, elapsed, _ = self.traced_call(req)
                best = elapsed if best is None else min(best, elapsed)
                if best < 0.5:
                    break
            timings[name] = best
            self.assertIn(env["status"], ("ready", "partial"), (name, env.get("reason")))
            if best >= 0.5:
                load1 = os.getloadavg()[0] if hasattr(os, "getloadavg") else 0.0
                # 与 JS 侧同族门（!process.env.CI）对齐：CI 共享 runner 上饱和也照红，不给
                # 「真劣化被转成 skip」留通道；仅本机饱和才声明不可测跳过。CI 判定取 GitHub
                # Actions 二键，per-key 判定与 check_runtime._env_says_ci 同款（键集是其子集）。
                is_ci = any(os.environ.get(k, "").strip().lower() not in ("", "0", "false")
                            for k in ("CI", "GITHUB_ACTIONS"))
                if load1 > 2.0 * (os.cpu_count() or 1) and not is_ci:
                    # 饱和可辨识性边界：500ms 视图门在饱和环境下无法区分「真劣化」与「健康视图跑在
                    # 饱和机器上」——显式声明跳过而非放宽；Windows 无 getloadavg 恒不跳（基线余量大）。
                    self.skipTest("机器饱和（1 分钟 loadavg %.0f > 2×%d 核）：500ms 视图门在饱和环境下"
                                  "不可测（无法区分真劣化与外部占载），跳过本次计时断言；CI 上饱和照红"
                                  % (load1, os.cpu_count() or 1))
            self.assertLess(best, 0.5, "%s took %.3fs" % (name, best))
        print("\n[tool-usage perf, %dk rows, seconds]" % (self.ROWS // 1000))
        for name, sec in timings.items():
            print("  %-16s %.3f" % (name, sec))

    def test_explain_uses_started_tool_index(self):
        cases = [
            ("records", {"kind": "mcp", "view": "records", "limit": 20,
                         "fromMs": self.now - 7 * DAY, "toMs": self.now}),
            ("summary", {"kind": "mcp", "view": "summary",
                         "fromMs": self.now - 7 * DAY, "toMs": self.now}),
            ("ranking", {"kind": "mcp", "view": "ranking", "dim": "session",
                         "fromMs": self.now - 7 * DAY, "toMs": self.now}),
            ("trend", {"kind": "mcp", "view": "trend"}),   # 无界趋势钳到最近 30 天，仍是范围查询
        ]
        con = sqlite3.connect("file:" + self.db.as_posix() + "?mode=ro", uri=True)
        self.addCleanup(con.close)
        checked = 0
        for name, req in cases:
            _env, _t, log = self.traced_call(req)
            hits = 0
            for sql, params in log:
                if "FROM tool_usage" not in sql:
                    continue
                plan = " ".join(str(r[-1]) for r in con.execute("EXPLAIN QUERY PLAN " + sql, params))
                if "tool_usage_started_tool_idx" in plan:
                    hits += 1
            self.assertGreaterEqual(hits, 1, "%s: no query used tool_usage_started_tool_idx" % name)
            checked += hits
        self.assertGreaterEqual(checked, 4)


class TrendFutureAndClampTests(ZuToolBase):
    """审查补锁（主代理）：未来小时不是零；请求范围宽于趋势窗口时轴外的行不折进边缘桶。"""

    def test_future_hours_are_missing_not_zero(self):
        # 「现在」固定为某个日期的 12:30，用例任何时刻运行都成立：原先取真实当前时间，
        # 00:00–01:00 之间「已结束的小时桶」为空，断言必红（2026-12-01 零点后实测）
        fixed = int(datetime(2026, 10, 15, 12, 30).timestamp() * 1000)
        with mock.patch("time.time", return_value=fixed / 1000.0):
            self.make_db(sessions=[S("s1")], tools=[U("u0", "s1", "WebSearch", fixed - 5 * HOUR)])
            env = self.q({"kind": "tool", "view": "trend", "fromMs": local_day_start_ms(fixed),
                          "toMs": local_day_start_ms(fixed) + DAY})
        self.assertEqual(env["data"]["bucket"], "hour")
        pts = env["data"]["points"]
        self.assertEqual(len(pts), 24)
        future = [p for p in pts if p["startMs"] > fixed]
        past = [p for p in pts if p["endMs"] <= fixed]
        self.assertEqual(len(future), 11, "12:30 之后还有 11 个整点小时桶（13 点到 23 点）")
        self.assertEqual(len(past), 12, "12 点及之前有 12 个已结束的小时桶")
        for p in future:
            self.assertEqual(p["state"], "missing", "还没到的小时没有观测，不得标成零")
            self.assertEqual(p["total"], 0)
        first = env["coverage"]["firstMs"]   # 最早一行：它之前的桶没有数据覆盖，按缺失处理
        for p in past:
            if p["endMs"] <= first:
                self.assertEqual(p["state"], "missing")
            else:
                self.assertIn(p["state"], ("explicit-zero", "observed"))

    def test_rows_outside_clamped_window_are_not_folded_into_edge_buckets(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("s1")], tools=[
            U("u0", "s1", "WebSearch", now - 40 * DAY),      # 窗口外（90 天请求被钳到 30 天）
            U("u1", "s1", "webReader", now - DAY),           # 窗口内
        ])
        env = self.q({"kind": "tool", "view": "trend", "fromMs": now - 90 * DAY, "toMs": now})
        self.assertTrue(env["data"]["clamped"])
        pts = env["data"]["points"]
        self.assertEqual(sum(p["total"] for p in pts), 1, "只有窗口内的那一行进入趋势")
        self.assertEqual(pts[0]["total"], 0, "窗口外的行不得折进第一个桶")


class ReviewFixTests(ZuToolBase):
    """收口审查补锁（2026-12-01）：limit / rankLimit 只认整数、缺省趋势窗口不标截断、IN 列表分块。"""

    def test_limit_and_rank_limit_must_be_integers(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("s1")], tools=[U("u0", "s1", "WebSearch", now - 3600000)])
        for bad in (20.0, 50.5, True, "20", None if False else 0):
            req = {"kind": "tool", "view": "records", "fromMs": now - DAY, "toMs": now, "limit": bad}
            env = self.q(req)
            self.assertEqual(env["status"], "unavailable", req)
            self.assertEqual(env["reason"], "bad_request", req)
        for good in (20, 50, 100):
            env = self.q({"kind": "tool", "view": "records", "fromMs": now - DAY, "toMs": now, "limit": good})
            self.assertEqual(env["status"], "ready", good)
        env = self.q({"kind": "tool", "view": "ranking", "dim": "tool", "fromMs": now - DAY, "toMs": now, "rankLimit": 20.0})
        self.assertEqual(env["reason"], "bad_request", "rankLimit 同样只认整数")

    def test_default_trend_window_is_not_reported_as_clamped(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("s1")], tools=[U("u0", "s1", "WebSearch", now - 3600000)])
        env = self.q({"kind": "tool", "view": "trend"})
        self.assertFalse(env["data"]["clamped"])
        self.assertAlmostEqual(env["range"]["fromMs"], now - 30 * DAY, delta=2000)
        wide = self.q({"kind": "tool", "view": "trend", "fromMs": now - 100 * DAY, "toMs": now})
        self.assertTrue(wide["data"]["clamped"], "显式超宽范围才是「被截断」")

    def test_mcp_filter_with_many_tool_names_chunks_the_in_list(self):
        now = int(time.time() * 1000)
        tools = [U("m%03d" % i, "s1", "mcp__srv%d__tool" % i, now - 3600000 - i) for i in range(260)]
        self.make_db(sessions=[S("s1")], tools=tools)
        log = []
        real_open = ZU._tool_usage_open

        def traced_open():   # 记录产品发出的 SQL：分块与否在新版 SQLite（绑定上限 25 万）下靠行为看不出，须看 SQL 形状
            con, err = real_open()
            return (_TracedCon(con, log) if con is not None else con), err
        with mock.patch.object(ZU, "_tool_usage_open", traced_open):
            env = self.q({"kind": "mcp", "view": "summary", "fromMs": now - DAY, "toMs": now, "category": "other"})
            self.assertEqual(env["status"], "ready")
            self.assertEqual(env["data"]["calls"], 260, "260 个不同工具名全算进来：分块后不丢")
            env = self.q({"kind": "mcp", "view": "records", "fromMs": now - DAY, "toMs": now, "category": "other", "limit": 100})
            self.assertEqual(env["data"]["total"], 260)
        in_sql = [sql for sql, _params in log if "tool_name IN (" in sql]
        self.assertTrue(in_sql, "记录到了带 IN 列表的查询")
        self.assertEqual(in_sql[0].count("tool_name IN ("), 2, "260 个工具名分成 200 + 60 两块，不撞旧版 SQLite 的绑定参数上限")


    def test_search_term_matching_a_category_label_filters_by_category(self):
        now = int(time.time() * 1000)
        self.make_db(sessions=[S("s1"), S("s2", "/p/读取", "网页读取相关的会话标题")], tools=[
            U("u0", "s1", "WebSearch", now - 3600000), U("u1", "s1", "webReader", now - 3600000),
            U("u2", "s1", "webReader", now - 7200000), U("u3", "s1", "zread", now - 7200000),
            U("u4", "s2", "Bash", now - 7200000),
            U("m0", "s1", "mcp__x_image_generation__a", now - 3600000),   # candidate
            U("m1", "s1", "mcp__mysites__a", now - 3600000),               # other
        ])
        win = {"fromMs": now - 7 * DAY, "toMs": now}
        tools = lambda q: self.q(dict(win, kind="tool", view="records", q=q))
        self.assertEqual(tools("webReader")["data"]["total"], 2, "工具原名照常可搜")
        self.assertEqual(tools("网页读取")["data"]["total"], 2, "分类显示名：按该分类筛选，不含标题里碰巧有这几个字的会话")
        self.assertEqual(tools("Web reader")["data"]["total"], 2, "英文显示名不分大小写")
        self.assertEqual(tools("web-reader")["data"]["total"], 2, "分类 id")
        self.assertEqual(tools("联网搜索")["data"]["total"], 1)
        self.assertEqual(tools("联网搜")["data"]["total"], 0, "只写了一半的词仍按文字匹配：不是完整分类名")
        self.assertEqual(tools("网页读取相关")["data"]["total"], 0, "更长的词按文字匹配会话标题以外没有工具名命中")
        # 用户已显式选了分类时，搜索词保持文字匹配（不悄悄改用户选的分类）
        mixed = self.q(dict(win, kind="tool", view="records", q="网页读取", category="search-prime"))
        self.assertEqual(mixed["data"]["total"], 0)
        # 其它视图同样生效
        self.assertEqual(self.q(dict(win, kind="tool", view="summary", q="网页读取"))["data"]["calls"], 2)
        mcp = self.q(dict(win, kind="mcp", view="records", q="待确认候选"))
        self.assertEqual(mcp["status"], "ready")
        self.assertEqual(mcp["data"]["total"], 1, "mcp 的分类名同样可搜")
        self.assertEqual(self.q(dict(win, kind="mcp", view="records", q="other"))["data"]["total"], 1)
        self.assertEqual(self.q(dict(win, kind="mcp", view="records", q="待确认"))["data"]["total"], 0, "只写了一半的词仍按文字匹配")
        # 改写成分类后与项目 / 官方过滤仍是「且」
        self.assertEqual(self.q(dict(win, kind="tool", view="records", q="开源仓库"))["data"]["total"], 1)
        self.assertEqual(self.q(dict(win, kind="tool", view="records", q="开源仓库", official="candidate"))["data"]["total"], 1)
        self.assertEqual(self.q(dict(win, kind="tool", view="records", q="开源仓库", official="official"))["data"]["total"], 0)
        key = tools("网页读取")["data"]["rows"][0]["projectKey"]   # 不透明项目键从回包行里取
        self.assertEqual(self.q(dict(win, kind="tool", view="records", q="网页读取", project=key))["data"]["total"], 2,
                         "改写成分类后与项目过滤仍是「且」")
        self.assertEqual(self.q(dict(win, kind="tool", view="records", q="网页读取", project="000000000000"))["data"]["total"], 0)


if __name__ == "__main__":
    unittest.main()
