# -*- coding: utf-8 -*-
"""usage-detail 子命令（usage-detail-query.md（git 历史），P3 规格修订 v2）的隔离回归。

全部用合成内存库 / scratch 文件库（HOME 指向空目录），绝不读真实用量库。
覆盖：七视图查询形状与字段、半开区间边界、366 天 clamp、limit 枚举、
keyset 翻页无重复漏行（含翻页间隙插入新完成行的钉窗语义）、游标指纹失配、
q 的 LIKE 转义、排序白名单、未归属桶与 parent 环/深度守卫、tier/cost/FX
与 0/缺失区分、mode=ro 写拒绝、宿主门、scope_unknown、totalCount 例外路径、
每视图 SQL 条数（无 N+1）、warnings 全枚举可达、10 万行夹具页延迟基线。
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

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import zusage  # noqa: E402

ZUSAGE = Path(__file__).resolve().parents[1] / "zusage.py"
NOW = int(time.time() * 1000)
# CliTests 的子进程最小环境。Windows 上缺 SystemRoot / WINDIR 时解释器会以奇怪方式失败，TEMP 供 tempfile
# 回落；HOME 与 USERPROFILE 一并指向夹具——Windows 的 Path.home() 不看 HOME，只认 USERPROFILE / HOMEPATH，
# 只设 HOME 会让 zusage.py 在导入期（resolve_db_path）就崩。与 tests/test_cli_stdio_utf8.py 同款。
_KEEP_ENV = ("PATH", "SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP")
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0   # CREATE_NO_WINDOW：不在 Windows 上闪控制台黑框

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


def add_session(con, sid, title="会话", directory="/proj", project_id="proj",
                parent_id=None):
    con.execute("INSERT INTO session VALUES (?,?,?,?,?,?,?,0,0,0)",
                (sid, parent_id, title, directory, project_id, NOW - 100000, NOW - 1000))


def add_row(con, rid, sid, turn="t1", source="main_turn", provider="zhipu",
            model="glm-5.3", status="completed", started=None, first=None,
            completed=None, dur=2000, ttft=500, inp=1000, out=200, reas=50,
            cw=100, cr=600, total=None):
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


def add_turn(con, sid, tid, completed, requests=2, umid=None, status="completed",
             inp=1000, out=200, reas=50, cr=600):
    con.execute(
        """INSERT INTO turn_usage VALUES (?,?,?,?,?,?,?,0,1,0,?,?,?,?,
           0,0,NULL,?)""",
        (sid, tid, status, completed - 3000, completed, 3000, requests,
         inp, out, reas, cr, umid))


def run_query(con, body):
    """直接走查询面（跳过宿主门/开库门——两门有独立用例）。"""
    return zusage._ud_query(con, body)


def item_ids(env):
    return [it.get("id") for it in env.get("items", [])]


class CountingCon:
    """数据 SQL 计数包装（EXPLAIN / PRAGMA 计划探测不计入——它们不是数据查询）。"""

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


class UsageDetailBase(unittest.TestCase):
    def setUp(self):
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())

    def tearDown(self):
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())


class ParseTests(UsageDetailBase):
    """请求校验：view 必选枚举、白名单、limit、bool 挡除、cursor 规则。"""

    def test_view_required_and_enum(self):
        con = fresh_con()
        for bad in ({}, {"scope": {"kind": "today"}}, {"view": "nope", "scope": {"kind": "today"}},
                    {"view": 7, "scope": {"kind": "today"}},
                    {"view": "requests", "scope": {"kind": "bogus"}}):
            env = run_query(con, bad)
            self.assertEqual((env["ok"], env["status"], env["reason"]),
                             (False, "unavailable", "bad_request"), bad)

    def test_limit_enum_and_bool_rejected(self):
        con = fresh_con()
        for lim in (30, 0, -1, "50", 20.0, True, False):
            env = run_query(con, {"view": "requests", "scope": {"kind": "today"}, "limit": lim})
            self.assertEqual(env["reason"], "bad_request", lim)
        env = run_query(con, {"view": "requests", "scope": {"kind": "today"}})
        self.assertIsNone(env["reason"])   # 缺省 limit=50 合法

    def test_limit_enum_values_accepted(self):
        con = fresh_con()
        for lim in (20, 50, 100):
            env = run_query(con, {"view": "requests", "scope": {"kind": "today"}, "limit": lim})
            self.assertNotEqual(env["reason"], "bad_request")

    def test_unknown_top_level_key_rejected(self):
        con = fresh_con()
        env = run_query(con, {"view": "requests", "scope": {"kind": "today"}, "evil": 1})
        self.assertEqual(env["reason"], "bad_request")

    def test_cursor_rejected_for_overview(self):
        con = fresh_con()
        env = run_query(con, {"view": "overview", "scope": {"kind": "today"}, "cursor": "{}"})
        self.assertEqual(env["reason"], "bad_request")

    def test_turns_view_scope_only_session(self):
        con = fresh_con()
        for kind in ("turn", "today", "project", "all_projects"):
            env = run_query(con, {"view": "turns", "scope": {"kind": kind}})
            self.assertEqual(env["reason"], "bad_request", kind)

    def test_sid_charset_and_scope_extras(self):
        con = fresh_con()
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "session", "sessionId": "bad sid!"}})
        self.assertEqual(env["reason"], "bad_request")
        env = run_query(con, {"view": "requests", "scope": {"kind": "today", "sessionId": "x"}})
        self.assertEqual(env["reason"], "bad_request")   # 非 turn/session scope 的 sessionId 必须为空
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "turn", "sessionId": "a1", "turnEndedMs": -5}})
        self.assertEqual(env["reason"], "bad_request")
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "today", "turnEndedMs": 5}})
        self.assertEqual(env["reason"], "bad_request")

    def test_project_directory_rules(self):
        con = fresh_con()
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "project", "directory": ""}})
        self.assertEqual(env["reason"], "bad_request")   # 锚点空 → bad_request
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "project", "directory": "///"}})
        self.assertEqual(env["reason"], "bad_request")   # 归一化后为空
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "project", "directory": "/a",
                                        "projectId": "bad id"}})
        self.assertEqual(env["reason"], "bad_request")
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "project",
                                        "directory": "x" * 2000}})
        self.assertEqual(env["reason"], "bad_request")   # >1024 字节

    def test_time_filters_validation(self):
        con = fresh_con()
        for f in ({"fromMs": -1}, {"toMs": 0}, {"fromMs": True},
                  {"fromMs": NOW, "toMs": NOW}, {"fromMs": NOW + 10, "toMs": NOW}):
            env = run_query(con, {"view": "requests", "scope": {"kind": "today"}, "filters": f})
            self.assertEqual(env["reason"], "bad_request", f)

    def test_sort_whitelist_per_view(self):
        con = fresh_con()
        env = run_query(con, {"view": "requests", "scope": {"kind": "today"},
                              "filters": {"sort": "cost_desc"}})
        self.assertEqual(env["reason"], "bad_request")
        env = run_query(con, {"view": "overview", "scope": {"kind": "today"},
                              "filters": {"sort": "token_desc"}})
        self.assertEqual(env["reason"], "bad_request")   # overview 白名单为空
        for view, sort in (("requests", "time_desc"), ("requests", "token_desc"),
                           ("models", "requests_desc"), ("sessions", "last_desc"),
                           ("projects", "requests_desc"), ("cost", "token_desc")):
            env = run_query(con, {"view": view, "scope": {"kind": "today"},
                                  "filters": {"sort": sort}})
            self.assertIsNone(env["reason"], (view, sort))

    def test_4kb_rejected_as_bad_request_contract(self):
        env = zusage.usage_detail_cli('{"view":"requests","scope":{"kind":"today"},"pad":"' + "x" * 5000 + '"}')
        code, line, err = env
        self.assertEqual((code, err), (0, None))
        self.assertEqual(json.loads(line)["reason"], "bad_request")

    def test_cli_missing_or_bad_arg_exit_nonzero(self):
        self.assertEqual(zusage.usage_detail_cli(None)[0], 2)
        self.assertEqual(zusage.usage_detail_cli("   ")[0], 2)
        self.assertEqual(zusage.usage_detail_cli("{nope")[0], 2)
        self.assertEqual(zusage.usage_detail_cli("[1,2]")[0], 2)


class ViewShapeTests(UsageDetailBase):
    """七视图的查询形状、字段与 SQL 条数（无 N+1）。"""

    def _fixture(self):
        con = fresh_con()
        add_session(con, "sess_a")
        add_row(con, "r1", "sess_a", turn="t1", completed=NOW - 2000,
                started=NOW - 4000, first=NOW - 3000)
        add_row(con, "r2", "sess_a", turn="t2", source="aux", model="glm-flash",
                provider="zhipu", completed=NOW - 1000, started=NOW - 1500,
                first=NOW - 1200, inp=10, out=5, reas=0, cw=0, cr=0, dur=300, ttft=100)
        add_turn(con, "sess_a", "t1", NOW - 2000, umid="m1")
        add_turn(con, "sess_a", "t2", NOW - 1000, umid="m2")
        con.commit()
        return con

    def test_requests_view_shape_and_fields(self):
        con = self._fixture()
        cc = CountingCon(con)
        env = run_query(cc, {"view": "requests",
                             "scope": {"kind": "session", "sessionId": "sess_a"}, "limit": 20})
        self.assertEqual(env["status"], "ready")
        self.assertEqual(env["totalCount"], 2)
        rows = {it["id"]: it for it in env["items"]}
        self.assertEqual(item_ids(env), ["r2", "r1"])   # completed_at desc
        r1 = rows["r1"]
        self.assertEqual(r1["modelId"], "glm-5.3")
        self.assertEqual(r1["providerId"], "zhipu")
        self.assertEqual(r1["querySource"], "main_turn")
        self.assertEqual(r1["sessionId"], "sess_a")
        self.assertEqual(r1["turnId"], "t1")
        self.assertEqual((r1["input"], r1["output"], r1["total"]), (1000, 200, 1200))
        self.assertEqual(r1["reasoning"], 50)
        self.assertEqual(r1["cacheRead"], 600)
        self.assertEqual(r1["cacheWrite"], 100)
        self.assertEqual(r1["durationMs"], 2000)
        self.assertEqual(r1["ttftMs"], 500)
        self.assertEqual(r1["genMs"], 2000)
        self.assertEqual(r1["rateTps"], 100)   # 200 tok / 2 s
        self.assertNotIn("rateUnavailableReason", r1)
        self.assertIn("costEstUsd", r1)   # 价表在时 0 也是有效值
        self.assertIn(r1.get("tier"), ("exact", "fuzzy", "default"))
        r2 = rows["r2"]
        self.assertEqual(r2["querySource"], "aux")
        self.assertNotIn("reasoning", r2)   # 缺失省略键不写 0
        self.assertNotIn("cacheRead", r2)
        # SQL 预算：首页 = 数据 + covers + 有界 COUNT（setup 与 covers 单独计）
        data_sqls = [s for s in cc.sqls if s.startswith("SELECT m.id, m.session_id")]
        self.assertEqual(len(data_sqls), 1, cc.sqls)
        self.assertEqual(len([s for s in cc.sqls if "FROM (SELECT 1" in s]), 1)
        covers = [s for s in cc.sqls if s.startswith("select provider_id")]
        self.assertEqual(len(covers), 1, cc.sqls)

    def test_requests_cursor_page_sql_budget(self):
        con = fresh_con()
        add_session(con, "s1")
        rows = []
        for i in range(25):
            ts = NOW - i * 1000
            rows.append(("c%02d" % i, "s1", "t1", "main_turn", "zhipu", "glm-5.3",
                         "completed", ts - 500, ts - 400, ts, 300, 100, 10, 5, 0, 0, 0, 15))
        con.executemany(
            """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
               model_id, status, started_at, first_token_at, completed_at, duration_ms,
               time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
               cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", rows)
        con.commit()
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "session", "sessionId": "s1"}, "limit": 20})
        self.assertEqual(len(env["items"]), 20)
        self.assertIsNotNone(env["nextCursor"])
        cc = CountingCon(con)
        env2 = run_query(cc, {"view": "requests",
                              "scope": {"kind": "session", "sessionId": "s1"},
                              "limit": 20, "cursor": env["nextCursor"]})
        self.assertEqual(len(env2["items"]), 5)
        self.assertEqual(env2["totalCount"], None)   # 续页不做 COUNT
        self.assertEqual(len([s for s in cc.sqls if s.startswith("SELECT m.id,")]), 1, cc.sqls)
        self.assertLessEqual(len([s for s in cc.sqls if s.startswith("select provider_id")]), 1)

    def test_models_view_rollup_and_budget(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "a1", "s1", model="glm-5.3", provider="zhipu", completed=NOW - 3000,
                inp=100, out=10, reas=0, cw=0, cr=0, total=110)
        add_session(con, "s2")
        add_row(con, "a2", "s2", model="GLM-5.3", provider="other", completed=NOW - 2000,
                inp=200, out=20, reas=0, cw=0, cr=0, total=220)
        add_row(con, "a3", "s1", model="glm-flash", provider="zhipu", completed=NOW - 1000,
                inp=1, out=1, reas=0, cw=0, cr=0, total=2)
        cc = CountingCon(con)
        env = run_query(cc, {"view": "models", "scope": {"kind": "all_projects"}})
        self.assertEqual(env["status"], "ready")
        self.assertIsNone(env["totalCount"])
        top = env["items"][0]
        self.assertEqual(top["modelId"], "GLM-5.3")   # 大小写归一取展示名
        self.assertEqual(top["total"], 330)
        self.assertEqual(top["requests"], 2)
        self.assertEqual(top["sessions"], 2)   # 跨会话 distinct（各 provider 组求和不重不漏）
        provs = {p["providerId"]: p for p in top["providers"]}
        self.assertEqual(set(provs), {"zhipu", "other"})
        self.assertEqual(provs["zhipu"]["requests"], 1)
        # 单条数据 SQL（无 N+1）
        self.assertEqual(len([s for s in cc.sqls if "GROUP BY m.model_id" in s]), 1, cc.sqls)

    def test_sessions_view_shape_and_budget(self):
        con = fresh_con()
        add_session(con, "s1", title="主会话")
        add_session(con, "sess_subagent_s9", title=None, directory="/proj",
                    project_id="proj", parent_id="s1")
        add_row(con, "b1", "s1", completed=NOW - 2000, inp=100, out=10, reas=0, cw=0, cr=0)
        add_row(con, "b2", "s1", turn="t2", completed=NOW - 1000, inp=100, out=10, reas=0, cw=0, cr=0)
        add_row(con, "b3", "sess_subagent_s9", completed=NOW - 500, inp=5, out=1, reas=0, cw=0, cr=0)
        # 已删会话：model_usage 有行、session 无记录 → LEFT JOIN 全空 + unlinked_sessions
        add_row(con, "b4", "sess_deleted", completed=NOW - 300, inp=9, out=0, reas=0, cw=0, cr=0)
        cc = CountingCon(con)
        env = run_query(cc, {"view": "sessions", "scope": {"kind": "all_projects"}})
        self.assertEqual(env["status"], "partial")   # unlinked_sessions → 数据完整性 partial
        self.assertIn("unlinked_sessions", env["warnings"])
        rows = {it["sessionId"]: it for it in env["items"]}
        self.assertEqual(rows["s1"]["title"], "主会话")
        self.assertEqual(rows["s1"]["turns"], 2)
        self.assertEqual(rows["s1"]["total"], 220)
        self.assertNotIn("title", rows["sess_deleted"])   # 已删会话无标题：省略键
        self.assertTrue(rows["sess_subagent_s9"]["isSubagent"])
        self.assertEqual(rows["sess_subagent_s9"]["parentId"], "s1")
        # 预算 2：排行聚合 + 当页计价分组
        agg = [s for s in cc.sqls if "LEFT JOIN session" in s]
        price = [s for s in cc.sqls if "GROUP BY m.session_id, m.model_id" in s]
        self.assertEqual(len(agg), 1)
        self.assertEqual(len(price), 1, cc.sqls)

    def test_projects_view_all_projects_buckets(self):
        con = fresh_con()
        add_session(con, "m1", directory="/alpha", project_id="pAlpha")
        add_session(con, "c1", directory="/alpha", project_id="pAlpha", parent_id="m1")
        add_session(con, "g1", directory="/alpha", project_id="pAlpha", parent_id="c1")
        add_session(con, "orphan", directory="/lonely", project_id="")
        add_row(con, "p1", "m1", completed=NOW - 4000, inp=100, out=10, reas=0, cw=0, cr=0)
        add_row(con, "p2", "c1", completed=NOW - 3000, inp=50, out=5, reas=0, cw=0, cr=0)
        add_row(con, "p3", "g1", completed=NOW - 2000, inp=20, out=2, reas=0, cw=0, cr=0)
        add_row(con, "p4", "orphan", completed=NOW - 1000, inp=7, out=0, reas=0, cw=0, cr=0)
        cc = CountingCon(con)
        env = run_query(cc, {"view": "projects", "scope": {"kind": "all_projects"}})
        self.assertEqual(env["status"], "ready")
        top = env["items"][0]
        self.assertEqual(top["projectKey"], {"projectId": "pAlpha", "directoryKey": "/alpha"})
        # parent 链跨代全收：m1+c1+g1 三条都在根归属桶
        self.assertEqual(top["total"], 187)
        self.assertEqual(top["sessions"], 3)
        self.assertEqual(top["requests"], 3)
        unattr = [it for it in env["items"] if it.get("unattributed")]
        self.assertEqual(len(unattr), 1)
        self.assertEqual(unattr[0]["total"], 7)
        self.assertNotIn("projectKey", unattr[0])
        # 对账恒成立：Σ items.total == 全部行 total
        self.assertEqual(sum(it["total"] for it in env["items"]), 187 + 7)
        # 预算 3：细分组 + 会话轮数 + session 映射
        self.assertEqual(len([s for s in cc.sqls if "GROUP BY m.session_id, m.model_id" in s]), 1)
        self.assertEqual(len([s for s in cc.sqls if "FROM session" in s]), 1, cc.sqls)

    def test_projects_view_project_scope_lists_sessions(self):
        con = fresh_con()
        add_session(con, "m1", directory="/alpha", project_id="pA")
        add_session(con, "c1", directory="/alpha", project_id="pA", parent_id="m1")
        add_session(con, "other", directory="/beta", project_id="pB")
        add_row(con, "p1", "m1", completed=NOW - 2000, inp=100, out=10, reas=0, cw=0, cr=0)
        add_row(con, "p2", "c1", completed=NOW - 1000, inp=50, out=5, reas=0, cw=0, cr=0)
        add_row(con, "p3", "other", completed=NOW - 500, inp=999, out=0, reas=0, cw=0, cr=0)
        env = run_query(con, {"view": "projects",
                              "scope": {"kind": "project", "directory": "/alpha",
                                        "projectId": "pA"}})
        self.assertEqual(env["status"], "ready")
        self.assertEqual(env["meta"]["projectKey"],
                         {"projectId": "pA", "directoryKey": "/alpha"})
        ids = {it["sessionId"] for it in env["items"]}
        self.assertEqual(ids, {"m1", "c1"})   # 主会话 + 直系一层；目录锚点滤掉同 pid 碰撞

    def test_overview_view_shape_and_budget(self):
        con = fresh_con()
        add_session(con, "s1")
        add_session(con, "s2")
        add_row(con, "o1", "s1", completed=NOW - 2000, started=NOW - 4000, first=NOW - 3000)
        add_row(con, "o2", "s2", turn="t2", completed=NOW - 1000, started=NOW - 1400,
                first=NOW - 1300, inp=10, out=5, reas=0, cw=0, cr=0, dur=400, ttft=100)
        cc = CountingCon(con)
        env = run_query(cc, {"view": "overview", "scope": {"kind": "all_projects"}})
        self.assertEqual(env["status"], "ready")
        k = env["items"][0]
        self.assertEqual(k["requests"], 2)
        self.assertEqual(k["sessions"], 2)
        self.assertEqual(k["turns"], 2)
        self.assertEqual(k["averageDurationMs"], round((2000 + 400) / 2))   # main_turn >0 均值
        self.assertEqual(k["averageTtftMs"], 300)
        # r2 无思考段 → 生成窗 = completed−first = 300ms（非 started 窗）
        self.assertEqual(k["rateTps"], round((200 + 5) / ((2000 + 300) / 1000), 1))
        self.assertEqual(k["rateCoverage"], 1.0)
        self.assertEqual(env["coverage"]["firstMs"], NOW - 2000)
        self.assertEqual(env["dataTimeRange"]["toMs"], NOW - 1000)
        # 预算 ≤6：聚合 + 速率行 + covers + 费用分组（无作用域解析）
        self.assertLessEqual(len(cc.sqls), 6, cc.sqls)

    def test_cost_view_split_and_anchor(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "k1", "s1", completed=NOW - 2000, inp=1000, out=200, reas=50, cw=100, cr=600)
        add_row(con, "k2", "s1", model="zz-unknown-model-xyz", provider="ghost",
                completed=NOW - 1000, inp=0, out=0, reas=0, cw=0, cr=0, total=0)
        cc = CountingCon(con)
        env = run_query(cc, {"view": "cost", "scope": {"kind": "all_projects"}})
        self.assertEqual(env["status"], "ready")
        self.assertIn("cost_fuzzy", env["warnings"])   # 兜底均价 tier=default
        rows = {it["modelId"]: it for it in env["items"]}
        known = rows["glm-5.3"]
        # 分项与合计同一舍入序：Σ分项（未舍入）≈ 合计（同分子）
        parts = known["costInput"] + known["costCacheRead"] + known["costCacheWrite"] + known["costOutput"]
        self.assertLess(abs(parts - known["costEstUsd"]), 1e-8)   # 8 位舍入语义容差
        self.assertEqual(known["bareInput"], 1000 - 600 - 100)
        self.assertEqual(known["pureOutput"], 200 - 50)
        self.assertIn(known["tier"], ("exact", "fuzzy"))   # 只排除兜底 default
        self.assertEqual(known["priceVersion"], "current")
        unknown = rows["zz-unknown-model-xyz"]
        self.assertEqual(unknown["tier"], "default")
        self.assertEqual(unknown["costEstUsd"], 0.0)   # 0 是有效值（未知显 — 由 tier 承载）
        self.assertEqual(env["meta"]["rangeTotal"], {"total": 1200, "requests": 2})
        # 预算 2：分组页 + 整体 SUM 锚点（sqlite_master 元数据探测不计）
        self.assertEqual(len([s for s in cc.sqls if "FROM sqlite_master" not in s]), 2, cc.sqls)

    def test_cost_total_matches_token_pricing_rounding(self):
        try:
            import token_pricing
        except ImportError:
            self.skipTest("token_pricing 不可用")
        if zusage._pricing is None:
            self.skipTest("价表模块缺失")
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "k1", "s1", completed=NOW - 1000, inp=1000, out=200, reas=50, cw=100, cr=600)
        env = run_query(con, {"view": "cost", "scope": {"kind": "all_projects"}})
        it = env["items"][0]
        expected = token_pricing.compute_group_cost("glm-5.3", "zhipu", 1000, 200, 600, 100)
        self.assertEqual(it["costEstUsd"], expected)   # 舍入序逐字一致

    def test_cost_pricing_missing_keys_omitted(self):
        orig = zusage._pricing
        zusage._pricing = None
        try:
            con = fresh_con()
            add_session(con, "s1")
            add_row(con, "k1", "s1", completed=NOW - 1000)
            env = run_query(con, {"view": "cost", "scope": {"kind": "all_projects"}})
            it = env["items"][0]
            for key in ("costEstUsd", "tier", "costInput", "priceVersion", "fxRate"):
                self.assertNotIn(key, it)   # 价表缺失：费用整组省略，绝不写 0 假值
            env2 = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})
            self.assertNotIn("costEstUsd", env2["items"][0])
            self.assertNotIn("cost_fuzzy", env2["warnings"])
        finally:
            zusage._pricing = orig

    def test_turns_view_shape_and_budget(self):
        con = fresh_con()
        add_session(con, "s1")
        add_turn(con, "s1", "t2", NOW - 1000, requests=3, umid="m2", inp=500, out=50)
        add_turn(con, "s1", "t1", NOW - 5000, requests=1, umid="m1", inp=100, out=10)
        cc = CountingCon(con)
        env = run_query(cc, {"view": "turns", "scope": {"kind": "session", "sessionId": "s1"}})
        self.assertEqual(env["status"], "ready")
        self.assertEqual([it["turnId"] for it in env["items"]], ["t2", "t1"])
        top = env["items"][0]
        self.assertEqual(top["requests"], 3)   # model_request_count
        self.assertEqual(top["userMessageId"], "m2")
        self.assertEqual(top["total"], 550)
        self.assertIsNone(env["meta"]["projectKey"])
        turn_sqls = [s for s in cc.sqls if s.startswith("SELECT t.turn_id")]
        self.assertEqual(len(turn_sqls), 1, cc.sqls)   # 视图单条 SQL（含 completed_at 上界）
        self.assertIn("t.completed_at<?", turn_sqls[0])

    def test_fx_rate_marker_when_available(self):
        if zusage._pricing is None:
            self.skipTest("价表模块缺失")
        fx = None
        try:
            fx = zusage._pricing.fx_view()
        except Exception:
            fx = None
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "k1", "s1", completed=NOW - 1000)
        env = run_query(con, {"view": "cost", "scope": {"kind": "all_projects"}})
        it = env["items"][0]
        if isinstance(fx, dict) and fx.get("rate"):
            self.assertEqual(it["fxRate"], fx["rate"])
        else:
            self.assertNotIn("fxRate", it)   # 无汇率：省略键，UI 按 USD 原值显示


class WindowTests(UsageDetailBase):
    """半开区间、366 天 clamp、today 当地零点、翻页钉窗。"""

    def _rows_at(self, con, *ts_list):
        add_session(con, "s1")
        for i, ts in enumerate(ts_list):
            add_row(con, "w%d" % i, "s1", completed=ts, started=ts - 100, first=ts - 50,
                    inp=1, out=1, reas=0, cw=0, cr=0, dur=300, ttft=10)

    def test_half_open_boundary(self):
        con = fresh_con()
        start, end = NOW - 5000, NOW
        self._rows_at(con, start, end)   # 恰在 start / end 毫秒的行
        env = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                              "filters": {"fromMs": start, "toMs": end}})
        self.assertEqual(item_ids(env), ["w0"])   # [start,end)：start 在内、end 在外
        env2 = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                               "filters": {"fromMs": end, "toMs": end + 5000}})
        self.assertEqual(item_ids(env2), ["w1"])   # 行归属唯一
        env3 = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"},
                               "filters": {"fromMs": start, "toMs": end}})
        self.assertEqual(env3["items"][0]["requests"], 1)

    def test_range_clamped_at_366_days(self):
        con = fresh_con()
        start = NOW - 367 * 86400000
        self._rows_at(con, start + 1000, NOW - 1000)   # 一条在 clamp 后窗外、一条在内
        env = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                              "filters": {"fromMs": start}})
        self.assertEqual(env["warnings"], ["range_clamped"])
        self.assertEqual(env["status"], "ready")   # 展示质量类 → ready + 注记条
        self.assertEqual(item_ids(env), ["w1"])   # clamp 到 end−366d，老行在窗外

    def test_today_window_local_midnight(self):
        con = fresh_con()
        lt = time.localtime(NOW // 1000)
        midnight = int(time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))) * 1000
        self._rows_at(con, midnight - 1, midnight + 1)
        env = run_query(con, {"view": "requests", "scope": {"kind": "today"}})
        self.assertEqual(item_ids(env), ["w1"])   # 当地自然日零点入窗，昨夜最后一毫秒不入
        env2 = run_query(con, {"view": "overview", "scope": {"kind": "today"}})
        self.assertEqual(env2["items"][0]["requests"], 1)

    def test_default_window_is_7_days(self):
        con = fresh_con()
        self._rows_at(con, NOW - 8 * 86400000, NOW - 1000)
        env = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"}})
        self.assertEqual(item_ids(env), ["w1"])
        self.assertEqual(env["warnings"], [])

    def test_explicit_from_replaces_default_window(self):
        con = fresh_con()
        self._rows_at(con, NOW - 40 * 86400000, NOW - 35 * 86400000, NOW - 1000)
        env = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                              "filters": {"fromMs": NOW - 40 * 86400000}})
        self.assertEqual(sorted(item_ids(env)), ["w0", "w1", "w2"])   # 40 天窗不收窄到 7 天


class TurnScopeTests(UsageDetailBase):
    """turn scope：轮重推导、turnEndedMs 提示、query_source 不限、回退标注。"""

    def _fixture(self):
        con = fresh_con()
        add_session(con, "sess_t")
        # 旧轮 t1（有 turn_usage 行 + user_message_id）、新轮 t2（无 turn_usage 行=进行中）
        add_row(con, "tr1", "sess_t", turn="t1", completed=NOW - 60000,
                started=NOW - 62000, first=NOW - 61000)
        add_turn(con, "sess_t", "t1", NOW - 60000, umid="m-old")
        add_row(con, "tr2", "sess_t", turn="t2", completed=NOW - 2000,
                started=NOW - 4000, first=NOW - 3000)
        add_row(con, "tr3", "sess_t", turn="t2", source="aux", completed=NOW - 1000,
                started=NOW - 1200, first=NOW - 1100, inp=5, out=5, reas=0, cw=0, cr=0,
                dur=200, ttft=50)
        con.commit()
        return con

    def test_latest_completed_turn_resolved(self):
        env = run_query(self._fixture(),
                        {"view": "overview", "scope": {"kind": "turn", "sessionId": "sess_t"}})
        self.assertEqual(env["meta"]["turnId"], "t2")
        self.assertEqual(env["status"], "partial")   # turn_usage 无行 → turn_fallback
        self.assertIn("turn_fallback", env["warnings"])
        self.assertIsNone(env["meta"]["userMessageId"])

    def test_turn_scope_includes_all_query_sources(self):
        con = self._fixture()
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "turn", "sessionId": "sess_t"}})
        self.assertEqual(len(env["items"]), 2)   # main_turn + aux（turn_id=? 不限 query_source）
        self.assertEqual(sorted(it["querySource"] for it in env["items"]), ["aux", "main_turn"])
        self.assertEqual({it["turnId"] for it in env["items"]}, {"t2"})

    def test_turn_ended_ms_hint_pins_older_turn(self):
        con = self._fixture()
        hint = NOW - 60000   # t1 完成时刻
        env = run_query(con, {"view": "overview",
                              "scope": {"kind": "turn", "sessionId": "sess_t",
                                        "turnEndedMs": hint}})
        self.assertEqual(env["meta"]["turnId"], "t1")   # completed_at ≤ 提示值+1s 的最新轮
        self.assertEqual(env["meta"]["userMessageId"], "m-old")
        self.assertNotIn("turn_fallback", env["warnings"])
        self.assertEqual(env["items"][0]["requests"], 1)

    def test_session_scope_ignores_time_filters(self):
        con = self._fixture()
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "session", "sessionId": "sess_t"},
                              "filters": {"fromMs": NOW - 1000, "toMs": NOW - 500}})
        self.assertEqual(len(env["items"]), 3)   # 全会话全集，筛选被忽略且无 warning
        self.assertEqual(env["warnings"], [])

    def test_unknown_session_is_scope_unknown(self):
        con = self._fixture()
        env = run_query(con, {"view": "requests", "scope": {"kind": "session",
                                                            "sessionId": "nope"}})
        self.assertEqual((env["ok"], env["reason"]), (False, "scope_unknown"))


class PaginationTests(UsageDetailBase):
    """keyset 翻页无重复漏行、钉窗、指纹失配与结构校验。"""

    def _fixture_250(self):
        con = fresh_con()
        add_session(con, "s1")
        rows = []
        for i in range(250):
            ts = NOW - i * 1000
            rows.append(("id%03d" % i, "s1", "t%03d" % (i // 10), "main_turn", "zhipu",
                         "glm-5.3", "completed", ts - 500, ts - 400, ts, 300, 100,
                         10, 5, 0, 0, 0, 15))
        con.executemany(
            """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
               model_id, status, started_at, first_token_at, completed_at, duration_ms,
               time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
               cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", rows)
        con.commit()
        return con

    def test_keyset_250_rows_no_dup_no_gap(self):
        con = self._fixture_250()
        seen = []
        cursor = None
        pages = 0
        while True:
            body = {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"},
                    "limit": 50}
            if cursor:
                body["cursor"] = cursor
            env = run_query(con, body)
            self.assertEqual(env["status"], "ready")
            seen.extend(item_ids(env))
            pages += 1
            cursor = env["nextCursor"]
            if not cursor:
                break
        self.assertEqual(pages, 5)
        self.assertEqual(len(seen), 250)
        self.assertEqual(len(set(seen)), 250)   # 无重复
        self.assertEqual(set(seen), {"id%03d" % i for i in range(250)})   # 无漏行

    def test_pinned_window_excludes_row_inserted_between_pages(self):
        con = fresh_con()
        add_session(con, "s1")
        for i in range(22):   # n0 最新、n21 最旧
            ts = NOW - (i + 1) * 1000
            add_row(con, "n%02d" % i, "s1", completed=ts, started=ts - 100, first=ts - 50,
                    inp=1, out=1, reas=0, cw=0, cr=0, dur=300, ttft=10)
        env = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"}, "limit": 20})
        self.assertEqual(item_ids(env), ["n%02d" % i for i in range(20)])   # 时间降序首页
        end_pin = json.loads(env["nextCursor"])["endMs"]
        # 翻页间隙插入新完成行：在首页钉住的窗口端之外 → 续页不可见（钉窗内无重复无遗漏）
        add_row(con, "new", "s1", completed=end_pin + 10, started=end_pin, first=end_pin + 5,
                inp=1, out=1, reas=0, cw=0, cr=0, dur=300, ttft=10)
        env2 = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                               "limit": 20, "cursor": env["nextCursor"]})
        self.assertEqual(item_ids(env2), ["n20", "n21"])
        self.assertIsNone(env2["nextCursor"])

    def test_cursor_fingerprint_mismatch_is_cursor_stale(self):
        con = self._fixture_250()
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "session", "sessionId": "s1"}, "limit": 50})
        cur = json.loads(env["nextCursor"])
        cur["f"] = "deadbeefdead"
        env2 = run_query(con, {"view": "requests",
                               "scope": {"kind": "session", "sessionId": "s1"},
                               "limit": 50, "cursor": json.dumps(cur)})
        self.assertEqual((env2["ok"], env2["reason"]), (False, "cursor_stale"))

    def test_filter_change_invalidates_cursor(self):
        con = self._fixture_250()
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "session", "sessionId": "s1"}, "limit": 50})
        env2 = run_query(con, {"view": "requests",
                               "scope": {"kind": "session", "sessionId": "s1"}, "limit": 100,
                               "cursor": env["nextCursor"]})
        self.assertEqual(env2["reason"], "cursor_stale")   # limit 进指纹 → 筛选变化防御

    def test_malformed_cursor_is_bad_request(self):
        con = self._fixture_250()
        for cur in ("{not json", json.dumps({"tv": 1, "key": "x"}), json.dumps(
                {"tv": -1, "key": "x", "f": "a", "endMs": 1, "turnId": None}),
                json.dumps({"tv": "x", "key": "x", "f": "a", "endMs": 1, "turnId": None}),
                json.dumps({"tv": 1, "key": "x", "f": "a", "endMs": 0, "turnId": None}))\
                :
            env = run_query(con, {"view": "requests",
                                  "scope": {"kind": "session", "sessionId": "s1"},
                                  "limit": 50, "cursor": cur})
            self.assertEqual(env["reason"], "bad_request", cur)

    def test_cursor_tv_accepts_finite_float(self):
        """库列可能为 REAL（毫秒带小数）：自签发 tv 放宽为有限数字，两跳不中断。"""
        con = self._fixture_250()
        cur = json.dumps({"tv": 1796004888909.392, "key": "id000", "f": "x",
                          "endMs": NOW, "turnId": None})
        # f 不匹配先于结构：先用合法指纹造一个
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "session", "sessionId": "s1"}, "limit": 50})
        cur = json.loads(env["nextCursor"])
        cur["tv"] = float(cur["tv"]) + 0.5   # 模拟 REAL 列的 tv
        cur["f"] = "deadbeefdead"
        env2 = run_query(con, {"view": "requests",
                               "scope": {"kind": "session", "sessionId": "s1"},
                               "limit": 50, "cursor": json.dumps(cur)})
        self.assertEqual(env2["reason"], "cursor_stale")   # 结构过、指纹失配（非 bad_request）
        con2 = fresh_con()
        add_session(con2, "s1")
        con2.execute(
            "INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,"
            " model_id, status, started_at, first_token_at, completed_at, duration_ms,"
            " time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,"
            " cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)"
            " VALUES ('f1','s1','t1','main_turn','zhipu','glm-5.3','completed',"
            "?,?,?,300,100,1,1,0,0,0,2)", (NOW - 2000, NOW - 1500, NOW - 1000.5))
        con2.commit()
        env3 = run_query(con2, {"view": "requests",
                                "scope": {"kind": "session", "sessionId": "s1"}, "limit": 50})
        self.assertEqual(env3["status"], "ready")
        self.assertEqual(env3["items"][0]["completedAt"], NOW - 1000.5)
        self.assertIsNone(env3["nextCursor"])   # 未满页无游标

    def test_turn_scope_cursor_pins_turn_id(self):
        con = fresh_con()
        add_session(con, "s1")
        for i in range(21):   # 同一轮 21 行 → limit 20 满页出游标
            add_row(con, "x%02d" % i, "s1", turn="t1", completed=NOW - (i + 1) * 100)
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "turn", "sessionId": "s1"}, "limit": 20})
        cur = json.loads(env["nextCursor"])
        self.assertEqual(cur["turnId"], "t1")   # 首页推导的轮写入游标
        env2 = run_query(con, {"view": "requests",
                               "scope": {"kind": "turn", "sessionId": "s1"}, "limit": 20,
                               "cursor": env["nextCursor"]})
        self.assertEqual({it["turnId"] for it in env2["items"]}, {"t1"})   # 续页钉住不再重推导
        self.assertEqual(len(env2["items"]), 1)

    def test_token_desc_sort_and_cursor(self):
        con = fresh_con()
        add_session(con, "s1")
        for i in range(22):   # total = 22-i → 互不相同
            add_row(con, "tk%02d" % i, "s1", completed=NOW - (i + 1) * 1000, out=22 - i,
                    inp=0, reas=0, cw=0, cr=0, total=22 - i)
        env = run_query(con, {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"},
                              "filters": {"sort": "token_desc"}, "limit": 20})
        self.assertEqual(item_ids(env)[0], "tk00")   # total desc
        self.assertEqual(item_ids(env)[-1], "tk19")
        env2 = run_query(con, {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"},
                               "filters": {"sort": "token_desc"}, "limit": 20,
                               "cursor": env["nextCursor"]})
        self.assertEqual(item_ids(env2), ["tk20", "tk21"])


class SearchTests(UsageDetailBase):
    """q 只匹配 model/provider 归一名，LIKE 元字符转义，不进 message/part。"""

    def _fixture(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "q1", "s1", model="a_b%c1", provider="p1", completed=NOW - 3000,
                inp=1, out=1, reas=0, cw=0, cr=0, total=2)
        add_row(con, "q2", "s1", model="axbxc1", provider="p2", completed=NOW - 2000,
                inp=1, out=1, reas=0, cw=0, cr=0, total=2)
        add_row(con, "q3", "s1", model="quote'ok", provider="p3", completed=NOW - 1000,
                inp=1, out=1, reas=0, cw=0, cr=0, total=2)
        con.commit()
        return con

    def test_like_metachars_escaped(self):
        con = self._fixture()
        env = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                              "filters": {"q": "_b%"}})
        self.assertEqual(item_ids(env), ["q1"])   # % _ 按字面量匹配，不命中 axbxc1
        env2 = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                               "filters": {"q": "'ok"}})
        self.assertEqual(item_ids(env2), ["q3"])   # 参数化：引号安全且按字面匹配
        env3 = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                               "filters": {"q": "\\"}})
        self.assertEqual(item_ids(env3), [])

    def test_model_exact_filter_case_insensitive(self):
        con = self._fixture()
        env = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                              "filters": {"model": "A_B%C1"}})
        self.assertEqual(item_ids(env), ["q1"])

    def test_provider_match_and_message_table_untouched(self):
        con = self._fixture()
        con.execute("CREATE TABLE message (id TEXT PRIMARY KEY, data TEXT)")
        con.execute("INSERT INTO message VALUES ('m1', 'a_b%c1 in body')")
        env = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                              "filters": {"q": "p2"}})
        self.assertEqual(item_ids(env), ["q2"])   # 命中 provider 归一名


class ProjectGuardTests(UsageDetailBase):
    """未归属桶、parent 环守卫、深度守卫与账本对账。"""

    def _rows_for(self, con, sid, rid, total):
        add_row(con, rid, sid, completed=NOW - 1000, inp=total, out=0, reas=0, cw=0, cr=0,
                total=total)

    def test_cycle_guard_terminates_and_ledger_holds(self):
        con = fresh_con()
        add_session(con, "ca", directory="/cyc", project_id="pC", parent_id="cb")
        add_session(con, "cb", directory="/cyc", project_id="pC", parent_id="ca")
        self._rows_for(con, "ca", "c1", 10)
        self._rows_for(con, "cb", "c2", 20)
        env = run_query(con, {"view": "projects", "scope": {"kind": "all_projects"}})
        self.assertEqual(env["status"], "ready")   # 环守卫保证终止，不抛不挂
        self.assertEqual(sum(it["total"] for it in env["items"]), 30)   # 账本恒成立

    def test_depth_guard_bounded_at_16(self):
        con = fresh_con()
        prev = None
        for i in range(18):
            sid = "d%02d" % i
            add_session(con, sid, directory="/deep", project_id="pD", parent_id=prev)
            self._rows_for(con, sid, "dr%02d" % i, i + 1)
            prev = sid
        env = run_query(con, {"view": "projects", "scope": {"kind": "all_projects"}})
        self.assertEqual(env["status"], "ready")
        self.assertEqual(sum(it["total"] for it in env["items"]), sum(range(1, 19)))

    def test_unattributed_bucket_single(self):
        con = fresh_con()
        add_session(con, "u1", directory="/x", project_id="")
        add_session(con, "u2", directory="/y", project_id="")
        self._rows_for(con, "u1", "u1r", 5)
        self._rows_for(con, "u2", "u2r", 6)
        env = run_query(con, {"view": "projects", "scope": {"kind": "all_projects"}})
        unattr = [it for it in env["items"] if it.get("unattributed")]
        self.assertEqual(len(unattr), 1)   # 单一未归属桶
        self.assertEqual(unattr[0]["total"], 11)
        self.assertEqual(unattr[0]["sessions"], 2)

    def test_project_scope_anchor_missing_is_scope_unknown(self):
        con = fresh_con()
        add_session(con, "m1", directory="/real", project_id="pR")
        self._rows_for(con, "m1", "mr", 5)
        env = run_query(con, {"view": "overview",
                              "scope": {"kind": "project", "directory": "/ghost"}})
        self.assertEqual((env["ok"], env["reason"]), (False, "scope_unknown"))

    def test_partial_sessions_for_cross_generation_rows(self):
        con = fresh_con()
        add_session(con, "m1", directory="/alpha", project_id="pA")
        add_session(con, "c1", directory="/alpha", project_id="pA", parent_id="m1")
        add_session(con, "g1", directory="/alpha", project_id="pA", parent_id="c1")
        self._rows_for(con, "m1", "pr1", 10)
        self._rows_for(con, "c1", "pr2", 20)
        self._rows_for(con, "g1", "pr3", 40)   # 跨代孙会话：同 project_id 但在集合外
        env = run_query(con, {"view": "overview",
                              "scope": {"kind": "project", "directory": "/alpha",
                                        "projectId": "pA"}})
        self.assertIn("partial_sessions", env["warnings"])
        self.assertEqual(env["status"], "partial")
        self.assertEqual(env["items"][0]["total"], 30)   # 只计 主会话+直系一层
        self.assertEqual(env["items"][0]["sessions"], 2)


class GateTests(UsageDetailBase):
    """宿主门、开库门与只读契约（scratch 文件库，绝不触真实库）。"""

    def setUp(self):
        super().setUp()
        self._tmp = tempfile.TemporaryDirectory(prefix="ud-gate-")
        self.home = Path(self._tmp.name)
        self.db = self.home / "synth.db"
        con = sqlite3.connect(str(self.db))
        con.executescript(_SCHEMA)
        add_session(con, "s1")
        add_row(con, "g1", "s1", completed=NOW - 1000)
        con.commit()
        con.close()
        self._orig_db_path = zusage.zcode_db_path
        zusage.zcode_db_path = lambda cfg=None: self.db

    def tearDown(self):
        zusage.zcode_db_path = self._orig_db_path
        zusage.set_host(None)
        self._tmp.cleanup()
        super().tearDown()

    def test_unsupported_host(self):
        zusage.set_host("workbuddy")
        try:
            env = zusage.usage_detail_json({"view": "requests", "scope": {"kind": "today"}})
            self.assertEqual((env["ok"], env["status"], env["reason"]),
                             (False, "unavailable", "unsupported_host"))
        finally:
            zusage.set_host(None)

    def test_db_missing(self):
        zusage.zcode_db_path = lambda cfg=None: self.home / "no" / "db.sqlite"
        env = zusage.usage_detail_json({"view": "requests", "scope": {"kind": "today"}})
        self.assertEqual(env["reason"], "db_missing")

    def test_readonly_write_rejected(self):
        con, err = zusage._ud_open()
        self.assertIsNone(err)
        try:
            with self.assertRaises(sqlite3.OperationalError):
                con.execute("UPDATE session SET title='x' WHERE id='s1'")
            self.assertEqual(con.execute("PRAGMA query_only").fetchone()[0], 1)
        finally:
            con.close()

    def test_missing_model_usage_table_is_db_missing(self):
        con = sqlite3.connect(":memory:")
        con.executescript("CREATE TABLE session (id TEXT PRIMARY KEY)")
        env = run_query(con, {"view": "requests", "scope": {"kind": "today"}})
        self.assertEqual(env["reason"], "db_missing")

    def test_e2e_ready_via_gates(self):
        env = zusage.usage_detail_json({"view": "requests",
                                        "scope": {"kind": "session", "sessionId": "s1"}})
        self.assertEqual(env["status"], "ready")
        self.assertEqual(env["scopeKey"], "local:session:s1")
        self.assertEqual(len(env["items"]), 1)
        self.assertIsInstance(env["asOfMs"], int)


class CliTests(unittest.TestCase):
    """子进程端到端：stdout 恒一行契约 JSON、退出码契约、env 门。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="ud-cli-")
        self.home = Path(self._tmp.name)
        self.db = self.home / "synth.db"
        con = sqlite3.connect(str(self.db))
        con.executescript(_SCHEMA)
        add_session(con, "s1")
        add_row(con, "c1", "s1", completed=NOW - 1000)
        con.commit()
        con.close()

    def tearDown(self):
        self._tmp.cleanup()

    def _run(self, arg, host=None):
        env = {key: os.environ[key] for key in _KEEP_ENV if key in os.environ}
        env.update({"HOME": str(self.home), "USERPROFILE": str(self.home),
                    "ZCODE_SESSION_DB_PATH": str(self.db)})
        if host:
            env["ZUSAGE_HOST"] = host
        # CLI 把 stdout 钉成 UTF-8：父进程按 UTF-8 严格解码，产品侧的钉子被改坏时才看得见
        return subprocess.run(
            [sys.executable, "-B", str(ZUSAGE), "usage-detail", arg],
            capture_output=True, encoding="utf-8", env=env, timeout=60,
            cwd=str(ZUSAGE.parent), creationflags=_NO_WINDOW)

    def test_stdout_single_contract_line_exit_zero(self):
        proc = self._run(json.dumps({"view": "requests",
                                     "scope": {"kind": "session", "sessionId": "s1"}}))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        lines = proc.stdout.strip().splitlines()
        self.assertEqual(len(lines), 1)
        env = json.loads(lines[0])
        self.assertEqual(env["v"], 1)
        self.assertTrue(env["ok"])
        self.assertEqual(env["status"], "ready")
        self.assertEqual(env["requestId"], None)

    def test_request_id_echoed(self):
        proc = self._run(json.dumps({"v": 1, "view": "overview", "requestId": "zusage-1-2",
                                     "scope": {"kind": "session", "sessionId": "s1"}}))
        env = json.loads(proc.stdout.strip())
        self.assertEqual(env["requestId"], "zusage-1-2")

    def test_missing_and_unparseable_exit_nonzero(self):
        proc = self._run("")
        self.assertEqual(proc.returncode, 2)
        self.assertIn("usage-detail", proc.stderr)
        proc = self._run("{broken")
        self.assertEqual(proc.returncode, 2)

    def test_host_gate_via_env(self):
        proc = self._run(json.dumps({"view": "requests", "scope": {"kind": "today"}}),
                         host="workbuddy")
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(json.loads(proc.stdout.strip())["reason"], "unsupported_host")

    def test_db_missing_via_clean_home(self):
        empty = self.home / "empty"
        env = {key: os.environ[key] for key in _KEEP_ENV if key in os.environ}
        env.update({"HOME": str(empty), "USERPROFILE": str(empty)})
        proc = subprocess.run(
            [sys.executable, "-B", str(ZUSAGE), "usage-detail",
             json.dumps({"view": "requests", "scope": {"kind": "today"}})],
            capture_output=True, encoding="utf-8", timeout=60, env=env,
            cwd=str(ZUSAGE.parent), creationflags=_NO_WINDOW)
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(json.loads(proc.stdout.strip())["reason"], "db_missing")


class WarningsEnumTests(UsageDetailBase):
    """warnings 七枚举逐个可达（index_unknown_fullscan 除外——大夹具用例覆盖）。"""

    def test_reachable_warnings(self):
        self.assertEqual(
            sorted(zusage._UD_INTEGRITY_WARNINGS),
            ["groups_truncated", "partial_sessions", "turn_fallback", "unlinked_sessions"])
        con = fresh_con()
        # turn_fallback
        add_session(con, "s1")
        add_row(con, "f1", "s1", turn="tX", completed=NOW - 1000)
        env = run_query(con, {"view": "overview", "scope": {"kind": "turn",
                                                            "sessionId": "s1"}})
        self.assertIn("turn_fallback", env["warnings"])
        # range_clamped
        con2 = fresh_con()
        self._rows(con2)
        env = run_query(con2, {"view": "requests", "scope": {"kind": "all_projects"},
                               "filters": {"fromMs": NOW - 400 * 86400000}})
        self.assertIn("range_clamped", env["warnings"])
        # unlinked_sessions
        con3 = fresh_con()
        add_row(con3, "g1", "gone", completed=NOW - 1000)
        env = run_query(con3, {"view": "sessions", "scope": {"kind": "all_projects"}})
        self.assertIn("unlinked_sessions", env["warnings"])
        # partial_sessions
        con4 = fresh_con()
        add_session(con4, "m1", directory="/a", project_id="pA")
        add_session(con4, "c1", directory="/a", project_id="pA", parent_id="m1")
        add_session(con4, "g1", directory="/a", project_id="pA", parent_id="c1")
        for rid, sid in (("r1", "m1"), ("r2", "g1")):
            add_row(con4, rid, sid, completed=NOW - 1000, inp=1, out=0, reas=0, cw=0, cr=0)
        env = run_query(con4, {"view": "overview", "scope": {"kind": "project",
                                                             "directory": "/a",
                                                             "projectId": "pA"}})
        self.assertIn("partial_sessions", env["warnings"])
        # groups_truncated + cost_fuzzy 由 CostTruncationTests 覆盖

    def _rows(self, con):
        add_session(con, "s1")
        add_row(con, "w1", "s1", completed=NOW - 1000, inp=1, out=0, reas=0, cw=0, cr=0)


class CostTruncationTests(UsageDetailBase):
    """cost 组数上限 200：截断 + groups_truncated + 锚点对账 + 预算 2。"""

    def test_201_groups_truncated(self):
        con = fresh_con()
        add_session(con, "s1")
        rows = []
        for i in range(201):
            rows.append(("tr%03d" % i, "s1", "t1", "main_turn", "pv%03d" % i, "mk%03d" % i,
                         "completed", NOW - 3000 + i, NOW - 2500 + i, NOW - 2000 + i,
                         100, 10, 1, 1, 0, 0, 0, 2))
        con.executemany(
            """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
               model_id, status, started_at, first_token_at, completed_at, duration_ms,
               time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
               cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", rows)
        con.commit()
        zusage._UD_FULLSCAN_WARNED[0] = True   # 屏蔽 fullscan 提示，专测截断
        cc = CountingCon(con)
        env = run_query(cc, {"view": "cost", "scope": {"kind": "all_projects"}, "limit": 100})
        self.assertEqual(env["status"], "partial")
        self.assertIn("groups_truncated", env["warnings"])
        self.assertEqual(len(env["items"]), 100)   # 首页=limit；组集截到 200 上限并标注
        self.assertEqual(env["meta"]["rangeTotal"]["requests"], 201)   # 锚点=范围真值
        data = [s for s in cc.sqls if "FROM sqlite_master" not in s]   # 元数据探测不计
        self.assertEqual(len(data), 2, data)   # 修订 v2 补充 §2：分组 + 整体 SUM
        # 翻页在 200 组内继续：两页收完被截断保留的全部 200 组
        env2 = run_query(con, {"view": "cost", "scope": {"kind": "all_projects"},
                               "limit": 100, "cursor": env["nextCursor"]})
        self.assertEqual(len(env2["items"]), 100)
        self.assertIsNone(env2["nextCursor"])   # 第 201 组已截断，不再有下一页
        self.assertEqual(sum(it["requests"] for it in env["items"] + env2["items"]),
                         200)   # 两页收完截断保留的全部 200 组（各组 requests=1）


class LargeFixtureTests(UsageDetailBase):
    """10 万行大夹具：页延迟基线（目标 <2s——CI 常规载荷下硬门，单拍抖动按两拍取小容差，
    机器被外部任务饱和（loadavg > 2×核数）时显式声明不可测并跳过计时断言）、EXPLAIN 文本、
    index_unknown_fullscan 可达、totalCount >10000 回 null。单用例 <20s。"""

    ROWS = 100000

    @classmethod
    def setUpClass(cls):
        cls.con = sqlite3.connect(":memory:")
        cls.con.executescript(_SCHEMA)
        add_session(cls.con, "big")
        rows = []
        models = [("glm-5.3", "zhipu"), ("glm-flash", "zhipu"), ("deepseek-chat", "deepseek"),
                  ("kimi-k2", "moonshot"), ("qwen-max", "aliyun")]
        base = NOW - cls.ROWS * 1000
        for i in range(cls.ROWS):
            m, p = models[i % len(models)]
            ts = base + i * 1000
            rows.append(("L%07d" % i, "big", "bt%04d" % (i // 100),
                         "main_turn" if i % 5 else "subagent", p, m, "completed",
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

    def test_page_latency_baseline_and_fullscan_warning(self):
        zusage._UD_FULLSCAN_PLANS.clear()
        zusage._UD_FULLSCAN_WARNED[0] = False
        timings = {}
        cases = [
            ("requests", {"view": "requests", "scope": {"kind": "session", "sessionId": "big"},
                          "limit": 50}),
            ("requests_p2", {"view": "requests", "scope": {"kind": "session", "sessionId": "big"},
                             "limit": 50, "cursor": None}),
            ("overview", {"view": "overview", "scope": {"kind": "session", "sessionId": "big"}}),
            ("models", {"view": "models", "scope": {"kind": "all_projects"}}),
            ("sessions", {"view": "sessions", "scope": {"kind": "all_projects"}}),
            ("projects", {"view": "projects", "scope": {"kind": "all_projects"}}),
            ("cost", {"view": "cost", "scope": {"kind": "all_projects"}}),
            ("turns", {"view": "turns", "scope": {"kind": "session", "sessionId": "big"}}),
        ]
        # 先取一页真实游标供 requests_p2 用
        first = run_query(self.con, cases[0][1])
        self.assertEqual(len(first["items"]), 50)
        self.assertIsNone(first["totalCount"])   # 10 万行 >10000 → 放弃 COUNT 回 null
        self.assertIn("index_unknown_fullscan", first["warnings"])   # 夹具无二级索引 → 全表扫提示
        cases[1][1]["cursor"] = first["nextCursor"]
        # 「2s 目标」按类文档是页能力基线（p95 <2s），但单拍测量在 CI 载荷 / 同机并行任务下只有
        # 向上偏置：run 47650458964 macos-x64 models 单拍 2.042s 越限 42ms（该 runner 绿跑基线
        # 1.26-1.43s）。每页至多两拍取较小者与门比较——单拍环境抖动（含 _UD_FULLSCAN_PLANS
        # 清空后每页首次查询的计划冷拍）由第二拍消化，5s 级真劣化两拍都 ≥5s 照样红，门值不动。
        # 极端情形（机器被外部任务持续饱和，loadavg > 2×核数）：计时门在饱和环境下不可测——
        # 无法区分「页真劣化」与「健康页跑在饱和机器上」，此时显式声明跳过计时断言而非放宽门值；
        # CI 常规载荷（loadavg ≪ 2×核数）下门全额有效。
        for name, body in cases:
            best, env = None, None
            for _attempt in (0, 1):
                t0 = time.perf_counter()
                env = run_query(self.con, body)
                dt = time.perf_counter() - t0
                best = dt if best is None else min(best, dt)
                if best < 2.0:
                    break
            timings[name] = best
            if best >= 2.0:
                load1 = os.getloadavg()[0] if hasattr(os, "getloadavg") else 0.0
                # 与 JS 侧同族门（!process.env.CI）对齐：CI 共享 runner 上饱和也照红，不给
                # 「真劣化被转成 skip」留通道；仅本机饱和才声明不可测跳过。CI 判定取 GitHub
                # Actions 二键，per-key 判定与 check_runtime._env_says_ci 同款（键集是其子集）。
                is_ci = any(os.environ.get(k, "").strip().lower() not in ("", "0", "false")
                            for k in ("CI", "GITHUB_ACTIONS"))
                if load1 > 2.0 * (os.cpu_count() or 1) and not is_ci:
                    self.skipTest("机器饱和（1 分钟 loadavg %.0f > 2×%d 核）：页延迟能力门在饱和环境下"
                                  "不可测（无法区分真劣化与外部占载），跳过本次计时断言；CI 上饱和照红"
                                  % (load1, os.cpu_count() or 1))
            self.assertLess(best, 2.0, "%s 页延迟 %.3fs 超 2s 目标" % (name, best))
            self.assertEqual(env["ok"], True, name)
        # EXPLAIN QUERY PLAN 文本进测试日志（requests 页 / sessions 聚合页）
        for tag, sql, params in (
            ("requests", "SELECT id FROM model_usage WHERE session_id=? AND completed_at<?"
                         " ORDER BY completed_at DESC LIMIT 50", ("big", NOW)),
            ("sessions", "SELECT session_id, sum(computed_total_tokens) FROM model_usage"
                         " WHERE completed_at>=? AND completed_at<? GROUP BY session_id",
             (0, NOW)),
        ):
            plan = self.con.execute("EXPLAIN QUERY PLAN " + sql, params).fetchall()
            print("[usage-detail EXPLAIN %s] %s" % (tag, [row[-1] for row in plan]))
        print("[usage-detail latency p100 @100k rows] " + json.dumps(
            {k: round(v * 1000, 1) for k, v in timings.items()}))

    def test_sql_budgets_on_large_fixture(self):
        zusage._UD_FULLSCAN_WARNED[0] = True   # 已在另一用例验证，屏蔽干扰
        cc = CountingCon(self.con)
        run_query(cc, {"view": "requests", "scope": {"kind": "session", "sessionId": "big"},
                       "limit": 50})
        data = [s for s in cc.sqls if "FROM model_usage" in s]
        self.assertLessEqual(len(data), 3, data)   # 数据 + covers + 有界 COUNT
        cc2 = CountingCon(self.con)
        run_query(cc2, {"view": "projects", "scope": {"kind": "all_projects"}})
        data2 = [s for s in cc2.sqls if "FROM sqlite_master" not in s]   # 元数据探测不计
        self.assertLessEqual(len(data2), 3, data2)   # 细分组 + 会话轮数 + session 映射


class ReviewFixTests(UsageDetailBase):
    """独立 Review（P3-A05-review）修复项回归：MAJOR-1 / MINOR-1 / M1 / M3 /
    顺手 5 / 顺手 6。"""

    def _fixture(self):
        con = fresh_con()
        add_session(con, "s1")
        for i in range(25):
            ts = NOW - (i + 1) * 1000
            add_row(con, "rv%02d" % i, "s1", completed=ts, started=ts - 500,
                    first=ts - 400, inp=10, out=5, reas=0, cw=0, cr=0, total=15)
        con.commit()
        return con

    def test_cursor_tv_rejects_non_finite_and_huge(self):
        """MAJOR-1：tv=inf/-inf/1e308/NaN 不得产生续页（结构非法 → bad_request，
        绝不从窗头重放重复行）。"""
        con = self._fixture()
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "session", "sessionId": "s1"}, "limit": 20})
        base = json.loads(env["nextCursor"])
        for tv in (float("inf"), float("-inf"), 1e308, float("nan")):
            cur = dict(base)
            cur["tv"] = tv
            env2 = run_query(con, {"view": "requests",
                                   "scope": {"kind": "session", "sessionId": "s1"},
                                   "limit": 20, "cursor": json.dumps(cur)})
            self.assertEqual((env2["status"], env2["reason"]),
                             ("unavailable", "bad_request"), tv)
            self.assertEqual(env2["items"], [])   # 零重复行

    def test_q_percent_is_literal_not_wildcard(self):
        """M1：LIKE 转义去掉 % 的转义应变异存活——q 含 % 只命中字面 %。"""
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "m1", "s1", model="p50%off", provider="zhipu",
                completed=NOW - 2000, inp=1, out=1, reas=0, cw=0, cr=0, total=2)
        add_row(con, "m2", "s1", model="p50Xoff", provider="zhipu",
                completed=NOW - 1000, inp=1, out=1, reas=0, cw=0, cr=0, total=2)
        env = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                              "filters": {"q": "50%"}})
        self.assertEqual(item_ids(env), ["m1"])   # % 不当通配，"p50Xoff" 不命中

    def test_cursor_not_reusable_across_views(self):
        """M3：f 含 view——requests 的合法游标拿到 models 续页 → cursor_stale。"""
        con = self._fixture()
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "session", "sessionId": "s1"}, "limit": 20})
        env2 = run_query(con, {"view": "models",
                               "scope": {"kind": "session", "sessionId": "s1"},
                               "limit": 20, "cursor": env["nextCursor"]})
        self.assertEqual((env2["status"], env2["reason"]),
                         ("unavailable", "cursor_stale"))

    def test_cursor_fingerprint_includes_view(self):
        """R1-M13：view 本身必须进指纹。跨视图复用游标的端到端用例（上一条）里 requests→models
        还被缺省 sort 差异挡住，探不出「指纹漏 view」；夹具规模不足一页、拿不到 models /
        sessions 的真实游标，所以直接对指纹函数断言：仅 view 不同的两个规范请求指纹必须不同。"""
        base = {"kind": "session", "sessionId": "s1", "anchor": None, "projectId": None,
                "turnEndedMs": None, "q": "", "model": "", "sort": "token_desc", "limit": 20}
        win = (1700000000000, 1700086400000)
        a = zusage._ud_fingerprint(dict(base, view="models"), win)
        b = zusage._ud_fingerprint(dict(base, view="sessions"), win)
        self.assertNotEqual(a, b, "指纹必须包含 view")
        self.assertEqual(a, zusage._ud_fingerprint(dict(base, view="models"), win), "同请求指纹稳定")

    def test_bad_request_echoes_request_id(self):
        """顺手 5：bad_request 回执回显请求里的 requestId（有则回显，无则 null）。"""
        con = fresh_con()
        env = run_query(con, {"view": "requests", "requestId": "zusage-1-9",
                              "scope": {"kind": "today"}, "limit": 30})   # 30 不在白名单
        self.assertEqual(env["reason"], "bad_request")
        self.assertEqual(env["requestId"], "zusage-1-9")
        env2 = run_query(con, {"view": "requests", "scope": {"kind": "today"}, "limit": 30})
        self.assertIsNone(env2["requestId"])

    def test_inverted_window_is_bad_request(self):
        """顺手 6：toMs 早于缺省起点（start ≥ end）→ bad_request，不回空集。"""
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "w1", "s1", completed=NOW - 1000)
        env = run_query(con, {"view": "requests", "scope": {"kind": "all_projects"},
                              "filters": {"toMs": NOW - 20 * 86400000}})   # 早于缺省 7 天起点
        self.assertEqual((env["status"], env["reason"]),
                         ("unavailable", "bad_request"))

    def test_cursor_tampered_turn_id_is_cursor_stale(self):
        """R4-A：生效 turnId 进游标指纹；篡改 turnId（改另一轮或改 None）→ cursor_stale。"""
        con = fresh_con()
        add_session(con, "s1")
        for i in range(5):
            add_row(con, "old_%02d" % i, "s1", turn="t_old", model="m_secret_old",
                    completed=NOW - 60000 - i * 100)
        for i in range(22):
            add_row(con, "new_%02d" % i, "s1", turn="t_latest", model="m_new",
                    completed=NOW - (i + 1) * 100)
        con.commit()
        p1 = run_query(con, {"view": "requests",
                             "scope": {"kind": "turn", "sessionId": "s1"}, "limit": 20})
        self.assertEqual(p1["meta"]["turnId"], "t_latest")
        cur = json.loads(p1["nextCursor"])
        self.assertEqual(cur["turnId"], "t_latest")
        # 篡改为另一轮（保持原 f）→ cursor_stale，绝不泄出旧轮数据
        for evil_tid in ("t_old", None):
            tampered = dict(cur, turnId=evil_tid)
            p2 = run_query(con, {"view": "requests",
                                 "scope": {"kind": "turn", "sessionId": "s1"},
                                 "limit": 20, "cursor": json.dumps(tampered)})
            self.assertEqual((p2["ok"], p2["status"], p2["reason"]),
                             (False, "unavailable", "cursor_stale"), evil_tid)
            self.assertEqual(p2["items"], [])
        # 未篡改游标续页照常成功
        ok_p2 = run_query(con, {"view": "requests",
                                "scope": {"kind": "turn", "sessionId": "s1"},
                                "limit": 20, "cursor": p1["nextCursor"]})
        self.assertTrue(ok_p2["ok"])
        self.assertEqual(len(ok_p2["items"]), 2)
        self.assertEqual({it["turnId"] for it in ok_p2["items"]}, {"t_latest"})
        # 指纹函数本身区分 turn_id（保留 2 参调用兼容）
        base = {"view": "requests", "kind": "turn", "sessionId": "s1", "anchor": "",
                "projectId": "", "turnEndedMs": None, "q": "", "model": "",
                "sort": "time_desc", "limit": 20}
        win = (0, NOW)
        self.assertNotEqual(zusage._ud_fingerprint(base, win, "t_latest"),
                            zusage._ud_fingerprint(base, win, "t_old"))
        self.assertNotEqual(zusage._ud_fingerprint(base, win, "t_latest"),
                            zusage._ud_fingerprint(base, win, None))

    def test_falsy_wrong_types_rejected_as_bad_request(self):
        """R4-B：非 None 的错类型（含 []/False/0/"" 等假值）一律 bad_request，不靠 or 短路放行。"""
        con = self._fixture()
        bad_bodies = [
            {"view": "requests", "scope": {"kind": "today"}, "filters": []},
            {"view": "requests", "scope": {"kind": "today"}, "filters": ""},
            {"view": "requests", "scope": {"kind": "today"}, "filters": 0},
            {"view": "requests", "scope": {"kind": "today"}, "filters": False},
            {"view": "requests", "scope": {"kind": "today"}, "filters": {"q": False}},
            {"view": "requests", "scope": {"kind": "today"}, "filters": {"q": 0}},
            {"view": "requests", "scope": {"kind": "today"}, "filters": {"q": []}},
            {"view": "requests", "scope": {"kind": "today"}, "filters": {"model": 0}},
            {"view": "requests", "scope": {"kind": "today"}, "filters": {"model": False}},
            {"view": "requests", "scope": {"kind": "today"}, "filters": {"sort": False}},
            {"view": "requests", "scope": {"kind": "today"}, "filters": {"sort": 0}},
            {"view": "requests", "scope": {"kind": "today", "sessionId": False}},
            {"view": "requests", "scope": {"kind": "today", "sessionId": 0}},
            {"view": "requests", "scope": {"kind": "today", "directory": False}},
            {"view": "requests", "scope": {"kind": "today", "projectId": 0}},
            {"view": "requests", "scope": {"kind": "project", "directory": "/proj", "projectId": False}},
            {"view": "requests", "scope": {"kind": "today"}, "cursor": False},
            {"view": "requests", "scope": {"kind": "today"}, "cursor": 0},
        ]
        for body in bad_bodies:
            env = run_query(con, body)
            self.assertEqual((env["ok"], env["status"], env["reason"]),
                             (False, "unavailable", "bad_request"), body)
        # 合法 None / 缺键仍等于缺省
        ok_env = run_query(con, {"view": "requests",
                                 "scope": {"kind": "today", "sessionId": None,
                                           "directory": None, "projectId": None},
                                 "filters": {"q": None, "model": None, "sort": None},
                                 "limit": None, "cursor": None})
        self.assertTrue(ok_env["ok"], ok_env)

    def test_ms_fields_reject_unsafe_upper_bound(self):
        """R4-C：fromMs/toMs/turnEndedMs/cursor.endMs 超安全上界（>= 9e15）回 bad_request，不落 internal。"""
        con = self._fixture()
        env = run_query(con, {"view": "requests",
                              "scope": {"kind": "session", "sessionId": "s1"}, "limit": 20})
        base_cur = json.loads(env["nextCursor"])
        for huge in (9 * 10**15, 10**20):
            for body in (
                {"view": "requests", "scope": {"kind": "today"}, "filters": {"fromMs": huge}},
                {"view": "requests", "scope": {"kind": "today"}, "filters": {"toMs": huge}},
                {"view": "requests", "scope": {"kind": "today"},
                 "filters": {"fromMs": huge, "toMs": huge + 1000}},
                {"view": "requests",
                 "scope": {"kind": "turn", "sessionId": "s1", "turnEndedMs": huge}},
                {"view": "requests",
                 "scope": {"kind": "session", "sessionId": "s1"}, "limit": 20,
                 "cursor": json.dumps(dict(base_cur, endMs=huge))},
            ):
                res = run_query(con, body)
                self.assertEqual((res["ok"], res["status"], res["reason"]),
                                 (False, "unavailable", "bad_request"), (huge, body))
        # 合法毫秒值（约 1.7e12）正常放行
        ok_res = run_query(con, {"view": "requests",
                                 "scope": {"kind": "turn", "sessionId": "s1", "turnEndedMs": NOW}})
        self.assertTrue(ok_res["ok"], ok_res)

    def test_overview_turn_costs_short_circuits_above_cap(self):
        """R4-F：overview 前序 turns > _UD_COST_GROUP_CAP 时短路跳过轮级 GROUP BY SQL，仍标 groups_truncated。"""
        con = fresh_con()
        add_session(con, "s_many")
        rows = []
        for i in range(zusage._UD_COST_GROUP_CAP + 1):
            ts = NOW - (i + 1) * 1000
            rows.append(("tc%03d" % i, "s_many", "T%03d" % i, "main_turn", "zhipu", "glm-5.3",
                         "completed", ts - 500, ts - 400, ts, 300, 100, 10, 5, 0, 0, 0, 15))
        con.executemany(
            """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
               model_id, status, started_at, first_token_at, completed_at, duration_ms,
               time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
               cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", rows)
        con.commit()
        cc = CountingCon(con)
        env = run_query(cc, {"view": "overview",
                             "scope": {"kind": "session", "sessionId": "s_many"}})
        self.assertTrue(env["ok"])
        self.assertEqual(env["status"], "partial")
        self.assertIn("groups_truncated", env["warnings"])
        self.assertNotIn("perTurnAvgCostUsd", env["meta"])
        self.assertEqual(env["items"][0]["turns"], zusage._UD_COST_GROUP_CAP + 1)
        self.assertEqual(env["items"][0]["requests"], zusage._UD_COST_GROUP_CAP + 1)
        turn_cost_sqls = [s for s in cc.sqls if "coalesce(m.turn_id,''), m.model_id" in s]
        self.assertEqual(turn_cost_sqls, [], "轮数超帽时不得执行轮级费用 GROUP BY SQL")


class Round2FixTests(UsageDetailBase):
    """review-fix-merge 第 2 轮：models 视图补 avgTps 与 meta.rangeTotal（center 规格 §3.3 的
    「加权均速」「占比」两列此前读不到数据）；overview 对「全是不上报思考的模型」显式给
    reasoning=None（区分「不上报」与「上报了但为 0」）。"""

    def test_models_view_avg_tps_and_range_total(self):
        con = fresh_con()
        add_session(con, "s1")
        # glm-5.3 两条 main_turn：输出 100 / 300，首字→完成窗口 1000ms / 2000ms → 400 ÷ 3s ≈ 133.3 t/s
        add_row(con, "a1", "s1", model="glm-5.3", completed=NOW - 4000, started=NOW - 6000,
                first=NOW - 5000, inp=10, out=100, reas=0, cw=0, cr=0, total=110)
        add_row(con, "a2", "s1", model="glm-5.3", completed=NOW - 1000, started=NOW - 4000,
                first=NOW - 3000, inp=10, out=300, reas=0, cw=0, cr=0, total=310)
        # 无生成窗口的行：计入合计，不计入均速
        add_row(con, "a3", "s1", model="flash", completed=NOW - 500, started=None, first=None,
                inp=10, out=50, reas=0, cw=0, cr=0, total=60)
        env = run_query(con, {"view": "models", "scope": {"kind": "all_projects"}})
        self.assertEqual(env["status"], "ready")
        top = env["items"][0]
        self.assertEqual(top["modelId"], "glm-5.3")
        self.assertIsNotNone(top.get("avgTps"))
        self.assertLess(abs(top["avgTps"] - 133.3), 0.06, top["avgTps"])
        flash = [it for it in env["items"] if it["modelId"] == "flash"][0]
        self.assertNotIn("avgTps", flash)   # 无有效速度样本：键省略（渲染端显 —，不冒充 0）
        self.assertEqual(env["meta"]["rangeTotal"], {"total": 480, "requests": 3})

    def test_overview_reasoning_null_only_when_all_models_hide(self):
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "c1", "s1", model="claude-opus-5-5", completed=NOW - 1000, reas=0, total=100)
        env = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})
        self.assertIn("reasoning", env["items"][0])
        self.assertIsNone(env["items"][0]["reasoning"])   # 显式 null → 渲染端「该模型不上报思考」
        add_row(con, "g1", "s1", model="glm-5.3", completed=NOW - 500, reas=0, total=100)
        env2 = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})
        self.assertNotIn("reasoning", env2["items"][0])   # 混合范围：既不是「全不上报」也不是 >0 → 省略键
        add_row(con, "g2", "s1", model="glm-5.3", completed=NOW - 250, reas=7, total=100)
        env3 = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})
        self.assertEqual(env3["items"][0]["reasoning"], 7)   # 有上报值：数值优先


class DailyAudit20261203FixTests(UsageDetailBase):
    """2026-12-03 Windows 巡检修复回归：WDA-57/58/59/60/61。"""

    def test_projects_pagination_keyset_cursor_advances_cleanly(self):
        """WDA-57：projects 视图超页（>20 组）分页不得抛 KeyError，两页合集无重复无遗漏。"""
        con = fresh_con()
        for i in range(25):
            sid = "sp%02d" % i
            add_session(con, sid, title="S%02d" % i, directory="/proj/p%02d" % i,
                        project_id="proj_%02d" % i)
            add_row(con, "rp%02d" % i, sid, completed=NOW - (i + 1) * 1000,
                    inp=100 * (30 - i), out=50, total=100 * (30 - i) + 50)
        con.commit()
        p1 = run_query(con, {"view": "projects", "scope": {"kind": "all_projects"}, "limit": 20})
        self.assertEqual((p1["ok"], p1["status"]), (True, "ready"))
        self.assertEqual(len(p1["items"]), 20)
        self.assertTrue(p1.get("nextCursor"))
        p2 = run_query(con, {"view": "projects", "scope": {"kind": "all_projects"},
                             "limit": 20, "cursor": p1["nextCursor"]})
        self.assertEqual((p2["ok"], p2["status"]), (True, "ready"))
        self.assertEqual(len(p2["items"]), 5)
        self.assertIsNone(p2.get("nextCursor"))
        seen = [it["projectKey"]["projectId"] for it in p1["items"] + p2["items"]]
        self.assertEqual(len(seen), 25)
        self.assertEqual(len(set(seen)), 25)

    def test_project_scope_excludes_non_child_subagent_sessions_as_main(self):
        """WDA-58：_UD_PROJ_MAIN_COND 须用 substr(id,1,?)，不得把非直系 sess_subagent_* 误当主会话。"""
        con = fresh_con()
        add_session(con, "s_main", directory="/proj/alpha", project_id="alpha")
        add_session(con, "sess_subagent_child", directory="/proj/alpha", project_id="alpha",
                    parent_id="s_main")
        add_session(con, "sess_subagent_stray", directory="/proj/alpha", project_id="alpha",
                    parent_id=None)
        add_row(con, "r_main", "s_main", completed=NOW - 3000, inp=100, out=20, total=120)
        add_row(con, "r_child", "sess_subagent_child", completed=NOW - 2000, inp=50, out=10, total=60)
        add_row(con, "r_stray", "sess_subagent_stray", completed=NOW - 1000, inp=900, out=100, total=1000)
        con.commit()
        env = run_query(con, {"view": "overview",
                              "scope": {"kind": "project", "directory": "/proj/alpha", "projectId": "alpha"}})
        self.assertIn(env["status"], ("ready", "partial"))
        self.assertEqual(env["items"][0]["total"], 180)
        self.assertEqual(env["items"][0]["requests"], 2)

    def test_windows_crt_extreme_ms_timestamps_do_not_crash(self):
        """WDA-59：epoch 0 与公元 3000 年上界外毫秒值不触发 Windows CRT OSError(22)/OverflowError。"""
        con = fresh_con()
        add_session(con, "s1")
        add_row(con, "r1", "s1", completed=NOW - 1000, inp=10, out=5, total=15)
        con.commit()
        for bad in (32503680000001, 10**14, 9 * 10**15):
            res = run_query(con, {"view": "requests", "scope": {"kind": "today"},
                                  "filters": {"toMs": bad}})
            self.assertEqual((res["ok"], res["status"], res["reason"]),
                             (False, "unavailable", "bad_request"), bad)
        # epoch 0 本地午夜在 UTC+8 Windows 上为负 epoch，不得崩溃
        m0 = zusage._ud_local_midnight_ms(0)
        self.assertIsInstance(m0, int)
        h0 = zusage._ud_hour_clock(0)
        self.assertEqual(len(h0), 5)
        lbl = zusage._ud_bucket_label(0, "day")
        self.assertEqual(len(lbl), 10)
        # _tool_trend_axis 与 _tool_wall_to_ms 在 1969-12-31（负时区 Windows）与 1970-01-01/02 均不崩溃
        from datetime import datetime as _dt
        ms_1969 = zusage._tool_wall_to_ms(_dt(1969, 12, 31, 0, 0, 0))
        self.assertIsInstance(ms_1969, int)
        ax0 = zusage._tool_trend_axis(0, 3600000, "hour")
        self.assertIsInstance(ax0, list)
        ax1 = zusage._tool_trend_axis(86400000, 86400000 + 3600000, "hour")
        self.assertEqual(ax1, [(86400000, 86400000 + 3600000)])

    def test_cost_pricing_coverage_aggregates_all_groups_not_only_current_page(self):
        """WDA-60：cost 视图分页时 meta.pricingCoverage 统计全部未截断分组，不只计第 1 页。"""
        con = fresh_con()
        add_session(con, "s1")
        # 20 组高用量已知牌价模型（落在第 1 页）+ 2 组低用量未知模型（落在第 2 页）
        for i in range(20):
            add_row(con, "cg%02d" % i, "s1", provider="p%02d" % i, model="glm-5.3",
                    completed=NOW - (i + 1) * 1000, inp=10000 - i * 10, out=500, total=10500 - i * 10)
        for j in range(2):
            add_row(con, "cu%02d" % j, "s1", provider="unk%02d" % j, model="totally-unknown-xyz-%d" % j,
                    completed=NOW - (30 + j) * 1000, inp=100, out=20, total=120)
        con.commit()
        p1 = run_query(con, {"view": "cost", "scope": {"kind": "all_projects"}, "limit": 20})
        self.assertEqual(p1["status"], "ready")
        self.assertEqual(len(p1["items"]), 20)
        self.assertTrue(p1.get("nextCursor"))
        cov1 = p1["meta"]["pricingCoverage"]
        p2 = run_query(con, {"view": "cost", "scope": {"kind": "all_projects"},
                             "limit": 20, "cursor": p1["nextCursor"]})
        self.assertEqual(len(p2["items"]), 2)
        cov2 = p2["meta"]["pricingCoverage"]
        expected_total = sum(10500 - i * 10 for i in range(20)) + 240
        self.assertEqual(cov1["totalTokens"], expected_total)
        self.assertEqual(cov1["defaultGroups"], 2)
        self.assertEqual(cov1["defaultTokens"], 240)
        self.assertEqual(cov1, cov2, "第 1 页与第 2 页的覆盖率统计口径一致")

    def test_ud_open_handles_hash_character_in_db_path(self):
        """WDA-61：数据库路径含 # / 空格时 _ud_open 经 Path.as_uri() 正确只读打开。"""
        with tempfile.TemporaryDirectory() as td:
            sub = Path(td) / "proj #1 (test)"
            sub.mkdir()
            db_file = sub / "db #main.sqlite"
            con0 = sqlite3.connect(str(db_file))
            con0.executescript(_SCHEMA)
            con0.commit()
            con0.close()
            orig_fn = zusage.zcode_db_path
            zusage.zcode_db_path = lambda: db_file
            try:
                con_ro, err = zusage._ud_open()
                self.assertIsNone(err)
                self.assertIsNotNone(con_ro)
                try:
                    cnt = con_ro.execute("SELECT count(*) FROM model_usage").fetchone()[0]
                    self.assertEqual(cnt, 0)
                finally:
                    con_ro.close()
            finally:
                zusage.zcode_db_path = orig_fn


if __name__ == "__main__":
    unittest.main()
