# -*- coding: utf-8 -*-
"""项目累计（v159）：zusage._project_usage 聚合口径与 snapshot 注入/降级。

口径：session.project_id 同项目的全部主会话 + 其子代理会话（completed），
turns 按 session_id+turn_id 组合去重，worktree（不同 directory→project_id）不混入。
漂移夹具沿用 test_statusbar_rate 的最小表集（session 无 project_id 列）。

运行：python3 -B -m unittest discover -s tests -p 'test_*.py'
"""
import importlib.util
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = load("project_usage_zusage", REPO / "zusage.py")

SCHEMA = """
create table session (id text primary key, title text, parent_id text, project_id text,
  directory text, time_created integer, summary_additions integer, summary_deletions integer,
  summary_files integer);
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

# 漂移库：session 表无 project_id/directory 列（旧宿主库形态），_project_usage 走降级
DRIFT_SCHEMA = """
create table session (id text primary key, title text, parent_id text, time_created integer,
  summary_additions integer, summary_deletions integer, summary_files integer);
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


class FixtureBase(unittest.TestCase):
    def fixture(self, schema=SCHEMA):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(schema)
        return con

    def sess(self, con, sid, project="proj_repo", directory="/repo", parent=None):
        con.execute(
            "insert into session (id, title, parent_id, project_id, directory, time_created)"
            " values (?,?,?,?,?,?)", (sid, "t", parent, project, directory, 100))

    def usage(self, con, rid, sid, turn="t1", started=1000, completed=2000, total=100,
              status="completed", model="GLM-5.3"):
        con.execute(
            "insert into model_usage (id, session_id, turn_id, query_source, provider_id,"
            " model_id, status, started_at, first_token_at, completed_at, input_tokens,"
            " output_tokens, reasoning_tokens, cache_read_input_tokens,"
            " cache_creation_input_tokens, computed_total_tokens, tool_call_count, retry_count)"
            " values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (rid, sid, turn, "main_turn", "account:test", model, status, started,
             started + 10, completed, 60, 30, 5, 40, 2, total, 1, 0))


class ProjectUsageAggTests(FixtureBase):
    def test_aggregates_project_sessions_including_subagents(self):
        con = self.fixture()
        self.sess(con, "m1")
        self.sess(con, "m2")
        self.sess(con, "sess_subagent_x", parent="m1")   # 子代理：project_id 随父
        self.sess(con, "w1", project="proj_repo_worktrees-x", directory="/repo/.worktrees/x")
        self.usage(con, "r1", "m1", turn="t1", total=100)
        self.usage(con, "r2", "m1", turn="t2", started=2500, completed=3000, total=200)
        self.usage(con, "r3", "m2", turn="t1", total=50)
        self.usage(con, "r4", "sess_subagent_x", turn="t1", total=50)
        self.usage(con, "r5", "w1", turn="t1", total=999)   # worktree 独立项目
        p = zusage._project_usage(con, "m1")
        self.assertEqual(p["sessions"], 3)                  # m1/m2/子代理；worktree 不算
        self.assertEqual(p["turns"], 4)                     # m1/t1 m1/t2 m2/t1 sub/t1
        self.assertEqual(p["requests"], 4)
        self.assertEqual(p["total"], 400)                   # 不含 worktree 的 999
        self.assertEqual(p["input"], 240)
        self.assertEqual(p["output"], 120)
        self.assertEqual((p["started"], p["last_at"]), (1000, 3000))
        # 从子代理会话查询也归属同一项目（project_id 随父复制）
        self.assertEqual(zusage._project_usage(con, "sess_subagent_x")["total"], 400)

    def test_project_name_from_startup_directory(self):
        # v229：name=启动目录末段（正反斜杠归一，Windows 路径 POSIX 解析也正确）；
        # 目录缺失/根目录为空串——渲染端判空不渲染，不显假名。
        con = self.fixture()
        self.sess(con, "m1")
        self.sess(con, "w1", project="proj_repo_worktrees-x", directory="/repo/.worktrees/x")
        self.usage(con, "r1", "m1")
        self.assertEqual(zusage._project_usage(con, "m1")["name"], "repo")
        self.assertEqual(zusage._project_usage(con, "w1")["name"], "x")
        win = self.fixture()
        self.sess(win, "m1", directory="C:\\repo\\my-proj")
        self.usage(win, "r1", "m1")
        self.assertEqual(zusage._project_usage(win, "m1")["name"], "my-proj")
        bare = self.fixture()
        self.sess(bare, "m1", directory=None)
        self.usage(bare, "r1", "m1")
        self.assertEqual(zusage._project_usage(bare, "m1")["name"], "")

    def test_turn_id_reuse_counts_per_session(self):
        con = self.fixture()
        self.sess(con, "m1")
        self.sess(con, "m2")
        self.usage(con, "r1", "m1", turn="t1")
        self.usage(con, "r2", "m2", turn="t1")   # 同名 turn_id 跨会话各计一轮
        self.assertEqual(zusage._project_usage(con, "m1")["turns"], 2)

    def test_failed_requests_excluded(self):
        con = self.fixture()
        self.sess(con, "m1")
        self.usage(con, "r1", "m1", total=100)
        self.usage(con, "r2", "m1", turn="t2", total=500, status="error")
        p = zusage._project_usage(con, "m1")
        self.assertEqual((p["requests"], p["total"], p["turns"]), (1, 100, 1))

    def test_unknown_or_projectless_session_returns_none(self):
        con = self.fixture()
        self.sess(con, "m1", project=None, directory=None)
        self.assertIsNone(zusage._project_usage(con, "nope"))
        self.assertIsNone(zusage._project_usage(con, "m1"))

    def test_orphan_subagent_only_project_returns_none(self):
        # issue #547：项目下没有主会话（父会话不在该项目/已删/尚未落库）时 run() 无聚合对象。
        # 出口必须返回 None 交给渲染端降级，不能在 _project_light(None) 抛 TypeError——
        # 该异常会逃出快照的项目注入降级，整帧变成 {"error": …}，状态条除实时速度外全 0。
        con = self.fixture()
        self.sess(con, "sess_subagent_orphan", project="proj_orphan",
                  directory="/orphan", parent="gone")
        self.usage(con, "r1", "sess_subagent_orphan", total=100)
        self.assertIsNone(zusage._project_usage(con, "sess_subagent_orphan"))
        self.assertIsNone(zusage._project_usage(con, "sess_subagent_orphan", with_models=True))

    def test_large_project_in_clause_chunked(self):
        # v177：老 SQLite（<3.32）IN 变量上限 999——大项目会话数可超，聚合按 500/批分片；
        # 分片按 session_id 切，distinct 计数/求和跨片直接累加不重不漏。
        con = self.fixture()
        for i in range(600):
            sid = f"m{i:03d}"
            self.sess(con, sid)
            # 总量按模型分层（15>10）：跨片合并后的降序有确定序，平局序非契约不锁
            self.usage(con, f"r{i}", sid, turn="t1", total=10 + (i % 2) * 5,
                       model="model-a" if i % 2 else "model-b")
        p = zusage._project_usage(con, "m000")
        self.assertEqual(p["sessions"], 600)
        self.assertEqual(p["turns"], 600)
        self.assertEqual(p["requests"], 600)
        self.assertEqual(p["total"], 7500)   # 300×10 + 300×15
        pm = zusage._project_usage(con, "m000", with_models=True)
        self.assertEqual(len(pm["models"]), 2)   # 跨片按模型合并（每片 2 行 → 合并后仍 2）
        self.assertEqual([m["requests"] for m in pm["models"]], [300, 300])
        self.assertEqual([m["model"] for m in pm["models"]], ["model-a", "model-b"])   # 总量降序（model-a=300×15）

    def test_file_db_ttl_cache(self):
        # v177：缓存挂库文件身份（内存库不缓存）——命中省重扫（大库单项目聚合 ~40ms/次）、
        # TTL 过期重算、不同库文件天然隔离。
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)   # LIFO：先关连接再删目录（Windows 文件占用）
        dbpath = str(Path(td.name) / "db.sqlite")
        con = sqlite3.connect(dbpath)
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        self.sess(con, "m1")
        self.usage(con, "r1", "m1", total=100)
        p1 = zusage._project_usage(con, "m1")
        self.assertEqual(p1["total"], 100)
        full = (zusage._db_cache_key(con), ("proj_repo", "/repo"))   # 键含目录（issue #248）；v502 起不再带 with_models 位（轻/重行共用一条）
        self.assertIn(full, zusage._PROJ_CACHE)
        self.usage(con, "r2", "m1", turn="t2", total=200)
        self.assertEqual(zusage._project_usage(con, "m1")["total"], 300, "可信 revision 先于 TTL，立即反映新行")
        ts, val = zusage._PROJ_CACHE[full]
        zusage._PROJ_CACHE[full] = (ts - zusage._AGG_TTL_MS - 1, val)
        self.assertEqual(zusage._project_usage(con, "m1")["total"], 300, "TTL 过期重算")
        # 内存库不缓存：同一数据每次就地聚合
        mem = self.fixture()
        self.sess(mem, "m1")
        self.usage(mem, "r1", "m1", total=42)
        self.assertIsNone(zusage._db_cache_key(mem))
        self.assertEqual(zusage._project_usage(mem, "m1")["total"], 42)
        self.assertNotIn(zusage._db_cache_key(mem), zusage._PROJ_CACHE)

    def test_file_db_orphan_project_returns_none(self):
        # 同 #547 的缓存路径：真实运行库是文件库，_cached_project 会缓存 None 并原样返回；
        # 出口仍须 None 而非在 _project_light 上崩掉。
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)   # LIFO：先关连接再删目录（Windows 文件占用）
        con = sqlite3.connect(str(Path(td.name) / "db.sqlite"))
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        self.sess(con, "sess_subagent_orphan", project="proj_orphan",
                  directory="/orphan", parent="gone")
        self.usage(con, "r1", "sess_subagent_orphan", total=100)
        self.assertIsNone(zusage._project_usage(con, "sess_subagent_orphan"))
        self.assertIsNone(zusage._project_usage(con, "sess_subagent_orphan"))

    def test_models_full_list_desc_no_cap(self):
        con = self.fixture()
        self.sess(con, "m1")
        self.sess(con, "m2")
        for i in range(10):   # 10 个模型：m1 5 个、m2 5 个，总量互不相同
            self.usage(con, f"r{i}", "m1" if i % 2 == 0 else "m2",
                       turn=f"t{i}", total=100 * (i + 1), model=f"model-{i}")
        self.usage(con, "rx", "m2", turn="tx", total=5000, model="model-0")  # 提升总量
        p = zusage._project_usage(con, "m1", with_models=True)
        self.assertEqual([m["model"] for m in p["models"][:3]], ["model-0", "model-9", "model-8"])
        self.assertEqual(len(p["models"]), 10)         # 全量展示（v164 去截断）
        self.assertEqual(p["models"][0]["requests"], 2)  # model-0: m1 一条 + m2 一条
        self.assertNotIn("models_more", p)
        # 不取模型（轻量行）：字段空
        p2 = zusage._project_usage(con, "m1", with_models=False)
        self.assertEqual(p2["models"], [])

    def test_models_case_insensitive_dedup(self):
        con = self.fixture()
        self.sess(con, "m1")
        # 同一模型不同大小写形式（如 GLM-5.3 和 glm-5.3，GLM-5.3-Flash 和 glm-5.3-flash）
        self.usage(con, "r1", "m1", turn="t1", total=100, model="GLM-5.3")
        self.usage(con, "r2", "m1", turn="t2", total=200, model="glm-5.3")
        self.usage(con, "r3", "m1", turn="t3", total=50, model="glm-5.3-flash")
        self.usage(con, "r4", "m1", turn="t4", total=150, model="GLM-5.3-Flash")
        p = zusage._project_usage(con, "m1", with_models=True)
        self.assertEqual(len(p["models"]), 2, "大小写不同应合并为同个模型，不出现重复行")
        m_map = {m["model"]: m for m in p["models"]}
        self.assertIn("GLM-5.3", m_map, "优先保留含大写字母的规范展示名")
        self.assertIn("GLM-5.3-Flash", m_map)
        self.assertEqual(m_map["GLM-5.3"]["total"], 300)
        self.assertEqual(m_map["GLM-5.3"]["requests"], 2)
        self.assertEqual(m_map["GLM-5.3-Flash"]["total"], 200)
        self.assertEqual(m_map["GLM-5.3-Flash"]["requests"], 2)

    def test_session_snapshot_models_light_rows_without(self):
        con = self.fixture()
        self.sess(con, "m1")
        self.usage(con, "r1", "m1", total=100, model="GLM-5.3")
        self.usage(con, "r2", "m1", turn="t2", total=50, model="gpt-6.1-sol")
        full = zusage._session_snapshot(con, "m1", {"context_window": 200000})
        self.assertEqual([m["model"] for m in full["models"]], ["GLM-5.3", "gpt-6.1-sol"])
        self.assertEqual(full["models"][0]["total"], 100)
        light = zusage._light_snapshot(con, "m1", {"context_window": 200000})
        self.assertNotIn("models", light)


class ProjectSlugCollisionTests(FixtureBase):
    """issue #248：宿主 project_id slug 剥非 ASCII，同父目录纯中文目录名项目坍缩共享
    父目录 project_id——聚合按归一化目录等值过滤，碰撞项目互不混入。"""

    COLLID = "proj_d-projects-shared"

    def test_cjk_slug_collision_filtered_by_directory(self):
        con = self.fixture()
        self.sess(con, "m1", project=self.COLLID, directory="D:\\Projects\\Shared\\项目甲")
        self.sess(con, "m2", project=self.COLLID, directory="D:\\Projects\\Shared\\项目乙")
        self.sess(con, "sx", project=self.COLLID,
                  directory="D:\\Projects\\Shared\\项目甲", parent="m1")   # 甲的子代理
        self.usage(con, "r1", "m1", total=100)
        self.usage(con, "r2", "m2", total=500)
        self.usage(con, "r3", "sx", total=50)
        p = zusage._project_usage(con, "m1")
        self.assertEqual(p["sessions"], 2)      # m1+其子代理；乙不计入
        self.assertEqual(p["requests"], 2)
        self.assertEqual(p["total"], 150)
        self.assertEqual(p["name"], "项目甲")    # v229 显示名保留原始 Unicode
        self.assertEqual(zusage._project_usage(con, "m2")["total"], 500)   # 乙视角只统计乙

    def test_directory_normalization_equivalence(self):
        # 过滤键归一化：反斜杠/正斜杠、尾分隔、ASCII 大小写等价（Windows 不区分大小写）
        con = self.fixture()
        self.sess(con, "m1", project=self.COLLID, directory="D:\\Projects\\Shared\\项目甲")
        self.sess(con, "m2", project=self.COLLID, directory="d:/projects/shared/项目甲/")
        self.sess(con, "m3", project=self.COLLID, directory="D:\\Projects\\Shared\\项目乙")
        self.usage(con, "r1", "m1", total=100)
        self.usage(con, "r2", "m2", total=200)
        self.assertEqual(zusage._project_usage(con, "m1")["total"], 300)
        self.assertEqual(zusage._project_usage(con, "m3")["total"], 0)

    def test_collision_missing_directory_excluded(self):
        # 当前会话有目录锚点：directory 缺失的同 project_id 会话无法证明归属，不计入
        con = self.fixture()
        self.sess(con, "m1", project=self.COLLID, directory="D:\\Projects\\Shared\\项目甲")
        self.sess(con, "m2", project=self.COLLID, directory=None)
        self.usage(con, "r1", "m1", total=100)
        self.usage(con, "r2", "m2", total=500)
        self.assertEqual(zusage._project_usage(con, "m1")["total"], 100)

    def test_no_anchor_keeps_legacy_full_scope(self):
        # 当前会话 directory 缺失（旧库形态）：无锚点不过滤，保持原全量口径；
        # 有目录的对端不得被空锚点误剔（钉住 `not pkey or …` 短路豁免）
        con = self.fixture()
        self.sess(con, "m1", directory=None)
        self.sess(con, "m2", directory=None)
        self.sess(con, "m3", directory="/repo")
        self.usage(con, "r1", "m1", total=100)
        self.usage(con, "r2", "m2", total=500)
        self.usage(con, "r3", "m3", total=1000)
        self.assertEqual(zusage._project_usage(con, "m1")["total"], 1600)

    def test_file_db_cache_key_includes_directory(self):
        # 同 project_id 两个碰撞项目先后查询：TTL 内第二查不得命中甲的缓存值（键含目录）
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)   # LIFO：先关连接再删目录（Windows 文件占用）
        con = sqlite3.connect(str(Path(td.name) / "db.sqlite"))
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        self.sess(con, "m1", project=self.COLLID, directory="D:\\Projects\\Shared\\项目甲")
        self.sess(con, "m2", project=self.COLLID, directory="D:\\Projects\\Shared\\项目乙")
        self.usage(con, "r1", "m1", total=100)
        self.usage(con, "r2", "m2", total=500)
        self.assertEqual(zusage._project_usage(con, "m1")["total"], 100)
        self.assertEqual(zusage._project_usage(con, "m2")["total"], 500)
        self.assertEqual(zusage._project_usage(con, "m1")["total"], 100)


class ProjectSnapshotInjectTests(FixtureBase):
    def snapshot_with(self, con, force_sid, routes=None):
        proxy = mock.Mock(wraps=con)
        proxy.close = mock.Mock()
        with mock.patch.object(zusage, "connect", return_value=proxy), \
             mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
             mock.patch.object(zusage, "_AGG_CACHE", {}), \
             mock.patch.object(zusage, "_day_start", return_value=zusage._day_start()), \
             mock.patch.object(zusage, "_scan_session_ids", return_value=self.scan_rows), \
             mock.patch.object(zusage, "_remote_setup", return_value=None):
            return zusage.snapshot(force_sid=force_sid, routes=routes)

    def test_snapshot_injects_project_into_local_pool_rows(self):
        con = self.fixture()
        self.sess(con, "m1")
        self.sess(con, "m2")
        self.sess(con, "w1", project="proj_repo_worktrees-x", directory="/repo/.worktrees/x")
        self.usage(con, "r1", "m1", turn="t1", total=100, completed=3000)
        self.usage(con, "r2", "m2", turn="t1", total=50)
        self.usage(con, "r3", "w1", turn="t1", total=999)
        self.scan_rows = [("m1", 3000), ("m2", 2000), ("w1", 900)]
        snap = self.snapshot_with(con, "m1")
        # latest 行与顶层 session 同对象，注入一次两边可见
        self.assertIs(snap["recent"][0], snap["session"])
        self.assertEqual(snap["session"]["project"]["total"], 150)
        by_sid = {r["sid"]: r for r in snap["recent"]}
        self.assertEqual(by_sid["m2"]["project"]["total"], 150)
        self.assertEqual(by_sid["w1"]["project"]["total"], 999)
        # 完整行的项目聚合带模型明细；会话快照同样带
        self.assertEqual(by_sid["m2"]["project"]["models"][0]["model"], "GLM-5.3")
        self.assertEqual(snap["session"]["models"][0]["model"], "GLM-5.3")

    def test_snapshot_not_local_force_sid_has_no_project(self):
        con = self.fixture()
        self.sess(con, "m1")
        self.usage(con, "r1", "m1", total=100)
        self.scan_rows = [("m1", 2000)]
        snap = self.snapshot_with(con, "ghost")
        ghost = next(r for r in snap["recent"] if r["sid"] == "ghost")
        self.assertEqual(snap["not_local"], ["ghost"])
        self.assertNotIn("project", ghost)

    def test_snapshot_drift_schema_degrades_without_project(self):
        con = self.fixture(schema=DRIFT_SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        con.execute(
            "insert into model_usage (id, session_id, turn_id, status, started_at, completed_at)"
            " values ('r1', 's', 't1', 'completed', 1000, 2000)")
        self.scan_rows = [("s", 2000)]
        snap = self.snapshot_with(con, "s")
        self.assertNotIn("project", snap["session"])
        for row in snap["recent"]:
            self.assertNotIn("project", row)

    def test_snapshot_survives_orphan_subagent_project(self):
        # issue #547 端到端：孤儿行必须是**轻量行**（无 models 键）才会走
        # `_project_light(None)` 的崩溃路径；池内放 4 个主会话把孤儿行推到
        # full_n=len(force_sids)+3=4 之后，锁住真实生产形态。
        con = self.fixture()
        for i in range(1, 5):
            self.sess(con, f"m{i}")
            self.usage(con, f"r{i}", f"m{i}", total=100)
        self.sess(con, "sess_subagent_orphan", project="proj_orphan",
                  directory="/orphan", parent="gone")
        self.usage(con, "r5", "sess_subagent_orphan", total=500)
        self.scan_rows = [("m1", 5000), ("m2", 4000), ("m3", 3000), ("m4", 2000),
                          ("sess_subagent_orphan", 1000)]
        snap = self.snapshot_with(con, "m1")
        by_sid = {r["sid"]: r for r in snap["recent"]}
        self.assertNotIn("models", by_sid["sess_subagent_orphan"])   # 轻量行前提
        self.assertNotIn("project", by_sid["sess_subagent_orphan"])
        self.assertEqual(by_sid["m1"]["project"]["total"], 400)
        self.assertEqual(snap["session"]["project"]["total"], 400)

    def test_snapshot_project_injection_failure_degrades_one_row(self):
        # 项目注入的可选字段降级：聚合自身抛非 sqlite3 异常时，只丢该行 project，
        # 整帧照常返回（修复前 except 只捕 sqlite3.Error，TypeError 会让 snapshot 失败）。
        con = self.fixture()
        self.sess(con, "m1")
        self.usage(con, "r1", "m1", total=100)
        self.scan_rows = [("m1", 2000)]
        proxy = mock.Mock(wraps=con)
        proxy.close = mock.Mock()
        with mock.patch.object(zusage, "connect", return_value=proxy), \
             mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
             mock.patch.object(zusage, "_AGG_CACHE", {}), \
             mock.patch.object(zusage, "_scan_session_ids", return_value=self.scan_rows), \
             mock.patch.object(zusage, "_remote_setup", return_value=None), \
             mock.patch.object(zusage, "_project_usage", side_effect=TypeError("boom")):
            snap = zusage.snapshot(force_sid="m1")
        self.assertNotIn("project", snap["session"])
        for row in snap["recent"]:
            self.assertNotIn("project", row)

    def test_snapshot_scopes_local_rows_carry_project(self):
        # v177：scopes（泵按窗口 workspaceIdentity 上报）插入的本地行经 {...row} 展开
        # 同样携带 project 注入；远端身份行不注入。空身份不进 scopes（构建处 ident
        # 真值过滤），这里用非空非 remote 的手动绑定身份驱动插入路径。
        con = self.fixture()
        self.sess(con, "m1")
        self.sess(con, "m2")
        self.usage(con, "r1", "m1", turn="t1", total=100, completed=3000)
        self.usage(con, "r2", "m2", turn="t1", total=50)
        self.scan_rows = [("m1", 3000), ("m2", 2000)]
        routes = [{"sid": "m1", "workspaceIdentity": "ws-manual-a"},
                  {"sid": "ghost", "workspaceIdentity": "remote:ssh:host"}]
        snap = self.snapshot_with(con, "m1", routes=routes)
        scoped = [r for r in snap["recent"] if r.get("workspace_identity") == "ws-manual-a"]
        self.assertEqual(len(scoped), 1)
        self.assertEqual(scoped[0]["sid"], "m1")
        self.assertEqual(scoped[0]["project"]["total"], 150)   # 项目累计=m1+m2 全项目
        ghost = next(r for r in snap["recent"] if r["sid"] == "ghost")
        self.assertNotIn("project", ghost)


if __name__ == "__main__":
    unittest.main()
