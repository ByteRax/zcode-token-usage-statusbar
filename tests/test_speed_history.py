import importlib.util
import io
import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("zusage_v254", ROOT / "zusage.py")
zusage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(zusage)


# 进程内 serve 会按 TTL 拉新价表（真实联网，还会把 pricing-cache.json 写进检出目录）：回归不出网。
_NO_PRICING_REFRESH = None


def setUpModule():
    global _NO_PRICING_REFRESH
    if zusage._pricing is None:
        return   # 按脚本直跑时 zusage 导不到 token_pricing，serve 本就不刷新价表
    _NO_PRICING_REFRESH = mock.patch.object(zusage._pricing, "start_refresh", return_value=None)
    _NO_PRICING_REFRESH.start()


def tearDownModule():
    global _NO_PRICING_REFRESH
    if _NO_PRICING_REFRESH is not None:
        _NO_PRICING_REFRESH.stop()
        _NO_PRICING_REFRESH = None

SCHEMA = """
create table session (id text primary key, title text, parent_id text, time_created integer,
  project_id text, directory text);
create table model_usage (id text primary key, session_id text, turn_id text, query_source text,
  provider_id text, model_id text, status text, started_at integer, first_token_at integer,
  completed_at integer, input_tokens integer, output_tokens integer, reasoning_tokens integer,
  cache_read_input_tokens integer, cache_creation_input_tokens integer);
"""


class SpeedHistoryTests(unittest.TestCase):
    def setUp(self):
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self._seq = 0
        self.con.executescript(SCHEMA)
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        zusage._AGG_CACHE.clear()

    def tearDown(self):
        self.con.close()

    def sess(self, sid, title="", pid="proj_a", directory="/work/proj-a", parent=None):
        self.con.execute("insert into session values (?,?,?,?,?,?)",
                         (sid, title, parent, 0, pid, directory))

    def row(self, rid, sid, tid, out, gen_ms, inp=1000, model="glm", provider="p",
            qs="main_turn", status="completed", completed=None, reasoning=0, with_ft=True):
        # gen_ms = completed_at - first_token_at 的有效生成窗口
        self._seq += 1
        start = completed or (1000000 + self._seq * 100000)
        ft = start - gen_ms if with_ft else None
        self.con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (rid, sid, tid, qs, provider, model, status, start - gen_ms - 500,
             ft, start, inp, out, reasoning, 0, 0))

    def test_per_turn_weighted_speed_and_exclusions(self):
        self.sess("s1", "会话一")
        # 一轮三请求：两段有效 + 一段无效 gen_ms（100ms < 200ms 门槛），速度 = Σout/Σms
        self.row("a1", "s1", "t1", 100, 1000, model="glm")
        self.row("a2", "s1", "t1", 300, 2000, model="glm2")
        self.row("a3", "s1", "t1", 999, 100, model="glm")   # 无效段：不进分子/分母
        # 辅助源与子代理不计
        self.row("a4", "s1", "t2", 5000, 1000, qs="subagent")
        self.row("a5", "s1", "t3", 5000, 1000, qs="session_title")
        # 另一轮
        self.row("a6", "s1", "t4", 200, 4000, model="glm")
        self.con.commit()
        h = zusage._speed_history(self.con, "s1")
        self.assertEqual(len(h["turns"]), 2)
        t1, t2 = h["turns"]
        self.assertAlmostEqual(t1["out"], 400)
        self.assertAlmostEqual(t1["ms"], 3000)
        # 速度不由 Python 存 v，但 out/ms 足以唯一决定加权速度
        self.assertAlmostEqual(t1["out"] / (t1["ms"] / 1000), 400 / 3)
        self.assertEqual(t1["n"], 3)       # 含无效段请求数
        self.assertEqual(t1["o"], 1399)    # 轮内全部输出（含无效碎段）
        self.assertEqual(len(t1["msl"]), 2)  # 两个有效模型
        self.assertEqual(t1["msl"][0][0] >= t1["msl"][1][0] or t1["msl"][0][1] >= t1["msl"][1][1], True)

    def test_invalid_generation_window_dropped_not_zero_speed(self):
        self.sess("s1")
        self.row("b1", "s1", "t1", 500, 100)    # gen_ms < 200ms 无效
        self.row("b2", "s1", "t2", 500, 4000000)  # > 1h 无效
        self.con.commit()
        h = zusage._speed_history(self.con, "s1")
        self.assertEqual(h["turns"], [], "无效轮整轮丢弃，绝不显 0 t/s")

    def test_completed_only_and_null_turn_id_grouped_per_session(self):
        self.sess("s1")
        self.row("c1", "s1", "t1", 100, 1000)
        self.row("c2", "s1", "t1", 100, 1000, status="error")
        self.row("c3", "s1", None, 200, 1000)
        self.con.commit()
        h = zusage._speed_history(self.con, "s1")
        self.assertEqual(len(h["turns"]), 2)
        self.assertEqual(h["turns"][0]["o"], 100, "失败请求不进轮")
        self.assertEqual(h["turns"][1]["o"], 200, "NULL turn_id 旧行归并一组")

    def test_project_scope_uses_project_id_and_subagent_sessions(self):
        self.sess("s1", "主会话")
        self.sess("s2", "同项目另一会话")
        self.sess("sub1", "子代理", parent="s1")
        self.sess("s3", "别的项目", pid="proj_b", directory="/work/proj-b")
        self.row("d1", "s1", "t1", 100, 1000)
        self.row("d2", "s2", "t1", 100, 1000)
        self.row("d3", "sub1", "t1", 100, 1000)
        self.row("d4", "s3", "t1", 100, 1000)
        self.con.commit()
        h = zusage._speed_history(self.con, "s1")
        self.assertEqual(len(h["turns"]), 4, "全库轮表：所有项目的会话都在单一事实源里")
        self.assertEqual(h["source"], "local")
        # 范围由渲染端按本 pane sid + pids 判定；帧里 sids/pids 一一对应
        self.assertEqual(len(h["sids"]), len(h["pids"]))
        i_s3 = h["sids"].index("s3")
        self.assertEqual(h["pids"][i_s3][0], "proj_b")

    def test_index_tables_and_delta_timestamps_are_lossless(self):
        self.sess("s1", "会话一")
        self.row("e1", "s1", "t1", 100, 1000, completed=1000000)
        self.row("e2", "s1", "t2", 200, 2000, completed=2000000)
        self.con.commit()
        h = zusage._speed_history(self.con, "s1")
        self.assertEqual(len(h["sids"]), 1)
        self.assertEqual(h["snames"][0], "会话一")
        self.assertEqual(h["pids"][0][1], "proj-a")
        self.assertIn("glm", h["mnames"])
        # delta 还原绝对完成时刻
        acc, absolutes = 0, []
        for t in h["turns"]:
            acc += t["t"]
            absolutes.append(acc)
        self.assertEqual(absolutes, [1000000, 2000000])
        self.assertTrue(all("v" not in t for t in h["turns"]), "不存单点 t/s，渲染端统一加权")

    def test_cost_field_absent_when_pricing_module_missing(self):
        self.sess("s1")
        self.row("f1", "s1", "t1", 100, 1000)
        self.con.commit()
        with mock.patch.object(zusage, "_pricing", None):
            h = zusage._speed_history(self.con, "s1")
        self.assertNotIn("c", h["turns"][0])

    def test_column_drift_and_safe_wrapper_never_raise(self):
        self.con.executescript("""
        create table legacy_session (id text primary key, title text);
        """)
        # 模拟旧库：session 无 project_id/directory —— 可选增强字段应降级而非抛异常
        self.con.execute("drop table session")
        self.con.executescript("create table session (id text primary key, title text, parent_id text, time_created integer)")
        self.con.execute("insert into session values ('s1','old',null,0)")
        self.row("g1", "s1", "t1", 100, 1000)
        self.con.commit()
        h = zusage._speed_history_safe(self.con, "s1")
        self.assertIsNotNone(h)
        self.assertEqual(len(h["turns"]), 1)
        self.assertTrue(all(isinstance(x, list) for x in h["pids"]))

    def test_cross_day_and_cross_month_turns_keep_absolute_completion(self):
        self.sess("s1")
        self.row("h1", "s1", "t1", 100, 1000, completed=1000000)
        self.row("h2", "s1", "t2", 100, 1000, completed=1000000 + 40 * 86400000)
        self.con.commit()
        h = zusage._speed_history(self.con, "s1")
        acc = 0
        for t in h["turns"]:
            acc += t["t"]
        self.assertEqual(acc, 1000000 + 40 * 86400000)

    def test_bounded_scan_caps_turns(self):
        self.sess("s1")
        old = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 3
        try:
            for i in range(8):
                self.row("i%d" % i, "s1", "t%d" % i, 100, 1000, completed=1000000 + i * 100000)
            self.con.commit()
            h = zusage._speed_history(self.con, "s1")
            self.assertLessEqual(len(h["turns"]), 3)
            self.assertTrue(h["truncated"])
        finally:
            zusage._SPEED_HISTORY_MAX_TURNS = old

    def test_speed_segments_legacy_contract_unchanged(self):
        self.sess("s1")
        self.row("j1", "s1", "t1", 100, 1000)
        self.row("j2", "s1", "t2", 300, 1000)
        self.con.commit()
        covers = zusage._provider_first_token_covers(self.con)
        segs = zusage._speed_segments(self.con, "s1", covers)
        self.assertGreaterEqual(len(segs), 1)
        for s in segs:
            self.assertIn("v", s)
            self.assertIn("t", s)
            self.assertIn("i", s)
            self.assertIn("o", s)
            self.assertIn("n", s)
            self.assertIsInstance(s["v"], float)


class SpeedHistoryEmptyTests(unittest.TestCase):
    def setUp(self):
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SCHEMA)
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        zusage._SPEED_CACHE.clear()

    def tearDown(self):
        self.con.close()

    def test_empty_library_returns_empty_frame_without_exception(self):
        self.con.execute("insert into session values ('s1','empty',null,0,'proj_a','/p/a')")
        self.con.commit()
        h = zusage._speed_history(self.con, "s1")
        self.assertEqual(h["turns"], [])
        self.assertEqual(h["sids"], [])
        self.assertEqual(h["snames"], [])
        self.assertEqual(h["pids"], [])
        self.assertEqual(h["mnames"], [])
        self.assertFalse(h["truncated"])
        self.assertIsNotNone(zusage._speed_history_safe(self.con, "s1"), "空库不降级成 None")

    def test_only_auxiliary_requests_still_yield_empty_frame(self):
        self.con.execute("insert into session values ('s1','aux',null,0,'proj_a','/p/a')")
        self.con.execute("insert into model_usage values ('a','s1','t1','subagent','p','glm','completed',1000,1100,5000,100,300,0,0,0)")
        self.con.commit()
        h = zusage._speed_history_safe(self.con, "s1")
        self.assertIsNotNone(h)
        self.assertEqual(h["turns"], [])

    def test_sid_is_diagnostic_only_not_a_filter(self):
        self.con.execute("insert into session values ('s1','one',null,0,'proj_a','/p/a')")
        self.con.execute("insert into session values ('s2','two',null,0,'proj_b','/p/b')")
        self.con.execute("insert into model_usage values ('a','s1','t1','main_turn','p','glm','completed',1000,1100,5000,100,300,0,0,0)")
        self.con.execute("insert into model_usage values ('b','s2','t1','main_turn','p','glm','completed',2000,2100,6000,100,300,0,0,0)")
        self.con.commit()
        a = zusage._speed_history(self.con, "s1")
        b = zusage._speed_history(self.con, "s2")
        self.assertEqual([t["t"] for t in a["turns"]], [t["t"] for t in b["turns"]],
                         "全库轮表与传入 sid 无关，范围由渲染端按本 pane 判定")
        self.assertEqual(len(a["sids"]), 2)

    def test_cost_never_claims_full_price(self):
        self.con.execute("insert into session values ('s1','cost',null,0,'proj_a','/p/a')")
        self.con.execute("insert into model_usage values ('a','s1','t1','main_turn','p','glm','completed',1000,1100,5000,100,300,0,0,0)")
        self.con.commit()
        h = zusage._speed_history(self.con, "s1")
        # 价表可能含兜底均价，不置 cf → 展示层恒标「含兜底估价」
        self.assertNotIn("cf", h["turns"][0])


class SpeedHistoryFrameTests(unittest.TestCase):
    """v255：桌面快照链每一帧都必须带统一轮表（常驻 serve / legacySpawn 一次性 json），
    远端子查询与 CLI 手工 json 保持原 stdout 契约；避免 Tooltip 在 V2 与旧卡间闪回。"""

    def setUp(self):
        # 用仓库完整夹具建库：snapshot 的今日/费用/工具等查询都依赖真实表结构，
        # 简化 SCHEMA 会让 _today_detail 缺列后走既有异常分支，掩盖本类要测的门控。
        spec = importlib.util.spec_from_file_location("frame_schema", ROOT / "tests/test_statusbar_rate.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.con.executescript(mod.SCHEMA)
        self.con.execute("insert into session(id,title) values ('s1','one')")
        self.con.execute("""insert into model_usage
            (id,session_id,turn_id,query_source,provider_id,model_id,status,
             started_at,first_token_at,completed_at,input_tokens,output_tokens,
             reasoning_tokens,cache_read_input_tokens,cache_creation_input_tokens)
            values ('a','s1','t1','main_turn','p','glm','completed',1000,1100,5000,100,300,0,0,0)""")
        self.con.commit()
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        zusage._AGG_CACHE.clear()
        zusage._SPEED_CACHE.clear()

    def tearDown(self):
        self.con.close()

    def frame(self, argv, env=None):
        out = io.StringIO()
        with mock.patch.object(zusage, "connect", return_value=self.con), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 1}), \
                mock.patch.dict(os.environ, env or {}, clear=False), \
                mock.patch.object(zusage.sys, "stdout", out):
            zusage.main(argv)
        return json.loads(out.getvalue())

    def test_explicit_include_speed_history_gate(self):
        with mock.patch.object(zusage, "connect", return_value=self.con), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 1}):
            self.assertIn("speed_history", zusage.snapshot("s1", include_speed_history=True))
            self.assertNotIn("speed_history", zusage.snapshot("s1"))

    def test_serve_frame_has_history(self):
        request = json.dumps({"sids": ["s1"], "scopes": []})
        out = io.StringIO()
        with mock.patch.object(zusage, "connect", return_value=self.con), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 1}), \
                mock.patch.object(zusage.sys, "stdout", out), \
                mock.patch.object(zusage.sys, "stdin", io.StringIO(request + "\n")):
            zusage.main(["serve"])
        d = json.loads(out.getvalue())
        self.assertEqual(len(d["speed_history"]["turns"]), 1)

    def test_desktop_oneshot_json_frame_has_history(self):
        request = json.dumps({"sids": ["s1"], "scopes": []})
        d = self.frame(["json", request])
        self.assertEqual(len(d["speed_history"]["turns"]), 1,
                         "常驻进程回退帧缺轮表会让 V2 闪回旧版整卡")

    def test_remote_child_json_keeps_stdout_contract(self):
        d = self.frame(["json", "s1"], {"ZUSAGE_REMOTE_CHILD": "1"})
        self.assertNotIn("speed_history", d,
                         "远端子查询 stdout 不夹带桌面增强字段")
        self.assertNotIn("error", d)

    def test_lean_serve_frame_omits_desktop_fields(self):
        request = json.dumps({"sids": ["s1"], "scopes": [], "lean": True})
        out = io.StringIO()
        with mock.patch.object(zusage, "connect", return_value=self.con), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 1}), \
                mock.patch.object(zusage.sys, "stdout", out), \
                mock.patch.object(zusage.sys, "stdin", io.StringIO(request + "\n")):
            zusage.main(["serve"])
        d = json.loads(out.getvalue())
        self.assertNotIn("speed_history", d, "手机中继 lean 请求不计算桌面轮表")
        self.assertNotIn("all_projects", d, "lean 同时关闭 all_projects")

    def test_lean_oneshot_json_frame_omits_desktop_fields(self):
        request = json.dumps({"sids": ["s1"], "scopes": [], "lean": True})
        d = self.frame(["json", request])
        self.assertNotIn("speed_history", d, "常驻回退的一次性 json 复用同一 lean 请求")
        self.assertNotIn("all_projects", d)

    def test_lean_requires_explicit_boolean_true(self):
        request = json.dumps({"sids": ["s1"], "scopes": [], "lean": "true"})
        d = self.frame(["json", request])
        self.assertIn("speed_history", d, "非布尔真值不能当作 lean")
        self.assertIn("all_projects", d)
        self.assertFalse(zusage._query_lean("s1"))
        self.assertTrue(zusage._query_lean(json.dumps({"sids": ["s1"], "lean": True})))

    def test_failed_scan_falls_back_to_recent_success(self):
        # v257：完成轮瞬间的写窗口可能让全库扫描偶发失败；safe 应回退最近一次成功轮表，
        # 否则热重载后首帧恰逢失败时渲染端粘性为空，Tooltip 闪回旧版整卡。
        zusage._SPEED_CACHE.clear()
        with mock.patch.object(zusage, "_speed_history_cached",
                               side_effect=sqlite3.OperationalError("database is locked")):
            self.assertIsNone(zusage._speed_history_safe(self.con, "s1"),
                              "无任何成功值时仍降级 None")
        good = zusage._speed_history(self.con, "s1")
        zusage._SPEED_CACHE.clear()
        zusage._SPEED_CACHE[("k",)] = (int(time.time() * 1000), good)
        with mock.patch.object(zusage, "_speed_history_cached",
                               side_effect=sqlite3.OperationalError("database is locked")):
            self.assertIs(zusage._speed_history_safe(self.con, "s1"), good,
                          "扫描失败回退最近成功轮表（跨 dbkey）")
        zusage._SPEED_CACHE[("k",)] = (int(time.time() * 1000) - zusage._SPEED_HISTORY_STALE_MS - 1000, good)
        with mock.patch.object(zusage, "_speed_history_cached",
                               side_effect=sqlite3.OperationalError("database is locked")):
            self.assertIsNone(zusage._speed_history_safe(self.con, "s1"),
                              "超过 stale 上限不回退陈旧值")


class SpeedModelDetailTests(unittest.TestCase):
    """v384（specs/speed-tooltip-v3.md §1.1）：msl 扩为 [mIdx, out, ms, n] 四元组 +
    mkeys 身份表。旧渲染器只读 [0]/[1] 不受影响；渲染端 spdUnpack 的旧帧兼容是
    渲染侧契约，这里锁定 Python 产出的形状与身份正确性。"""

    def setUp(self):
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self._seq = 0
        self.con.executescript(SCHEMA)
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        zusage._SPEED_CACHE.clear()
        zusage._DAYS_CACHE.clear()

    def tearDown(self):
        self.con.close()

    def row(self, rid, sid, tid, out, gen_ms, model="glm", provider="p", completed=None):
        self._seq += 1
        start = completed or (1000000 + self._seq * 100000)
        self.con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (rid, sid, tid, "main_turn", provider, model, "completed", start - gen_ms - 500,
             start - gen_ms, start, 1000, out, 0, 0, 0))

    def test_msl_tuple_carries_per_model_window_and_request_count(self):
        self.con.execute("insert into session values ('s1','一',null,0,'proj','/w/a')")
        # 一轮两模型：glm 有 1 条有效行 + 1 条无效窗口行；glm2 仅 1 条有效行
        self.row("a1", "s1", "t1", 100, 1000, model="glm")
        self.row("a2", "s1", "t1", 999, 100, model="glm")    # 无效窗口：不进 out/ms，但 n 计入
        self.row("a3", "s1", "t1", 300, 2000, model="glm2")
        self.con.commit()
        h = zusage._speed_history(self.con, "s1")
        names = h["mnames"]
        t1 = h["turns"][0]
        self.assertEqual(len(t1["msl"]), 2, "仅 out>0 的模型入列")
        for e in t1["msl"]:
            self.assertEqual(len(e), 4, "v384 msl 为 [mIdx, out, ms, n] 四元组")
            self.assertTrue(all(isinstance(x, int) for x in e), "ms/n 为 int")
        by_name = {names[e[0]]: e for e in t1["msl"]}
        self.assertEqual(by_name["glm"][1:], [100, 1000, 2], "out=有效输出、ms=Σ有效窗口、n 含无效窗口行")
        self.assertEqual(by_name["glm2"][1:], [300, 2000, 1])

    def test_mkeys_parallel_to_mnames_with_provider_identity(self):
        self.con.execute("insert into session values ('s1','一',null,0,'proj','/w/a')")
        # 同名模型不同 provider → 三个独立身份（显示名都是 model_id）；provider 缺失用空串
        self.row("b1", "s1", "t1", 100, 1000, model="glm", provider="pa", completed=1000000)
        self.row("b2", "s1", "t2", 200, 2000, model="glm", provider="pb", completed=2000000)
        self.row("b3", "s1", "t3", 300, 3000, model="glm", provider="", completed=3000000)
        self.con.commit()
        h = zusage._speed_history(self.con, "s1")
        self.assertEqual(len(h["mkeys"]), len(h["mnames"]), "mkeys 与 mnames 平行")
        self.assertEqual(h["mnames"], ["glm", "glm", "glm"])
        self.assertEqual(h["mkeys"], ["pa\x1fglm", "pb\x1fglm", "\x1fglm"])
        # 轮内 msl[0] 的 mIdx 指回正确身份（delta 还原绝对完成时刻定位 t1）
        acc, by_time = 0, {}
        for t in h["turns"]:
            acc += t["t"]
            by_time[acc] = t
        t1 = by_time[1000000]
        self.assertEqual(h["mkeys"][t1["msl"][0][0]], "pa\x1fglm")
        self.assertEqual(t1["msl"][0][1:], [100, 1000, 1])

    def test_turn_tk_per_model_token_totals(self):
        """v457（specs/speed-tooltip-v3.md §25.1）：轮级 tk=与 msl 顺序对齐的每模型 Token
        总消耗（输入+输出，含无效窗口行）。只在多模型轮、或有未入列模型 token 时携带；
        单模型轮且无未入列 token 的轮不带（渲染端取轮级 i+o）。"""
        self.con.execute("insert into session values ('s1','一',null,0,'proj','/w/a')")
        # t1 两模型轮：glm 另有一条无效窗口行（out/ms 不计，token 计入）
        self.row("k1", "s1", "t1", 100, 1000, model="glm")
        self.row("k2", "s1", "t1", 999, 100, model="glm")
        self.row("k3", "s1", "t1", 300, 2000, model="glm2")
        # t2 单模型轮（无未入列 token）→ 不带 tk
        self.row("k4", "s1", "t2", 500, 5000, model="glm")
        # t3 恰一个入列模型，但另一模型只有无效窗口行（out=0 不入列）→ 带 tk，且不等于 i+o
        self.row("k5", "s1", "t3", 200, 1000, model="glm")
        self.row("k6", "s1", "t3", 999, 50, model="other")
        self.con.commit()
        h = zusage._speed_history(self.con, "s1")
        by_time, acc = {}, 0
        for t in h["turns"]:   # delta 还原绝对完成时刻
            acc += t["t"]
            by_time[acc] = t
        t1 = by_time[1300000]
        self.assertEqual(len(t1["msl"]), 2, "仅 out>0 的模型入列")
        self.assertIn("tk", t1, "多模型轮带 tk")
        # 每行 input=1000：glm=(1000+100)+(1000+999)=3099，glm2=1000+300=1300
        self.assertEqual({h["mnames"][e[0]]: t1["tk"][j] for j, e in enumerate(t1["msl"])},
                         {"glm2": 1300, "glm": 3099}, "tk 与 msl 逐条对齐（out 降序），含无效窗口行的 token")
        self.assertEqual((t1["i"], t1["o"]), (3000, 1399), "轮级 i/o 口径不变")
        t2 = by_time[1400000]
        self.assertNotIn("tk", t2, "单模型轮无未入列 token → 不带 tk")
        self.assertEqual((t2["i"], t2["o"]), (1000, 500), "缺席 tk 时该模型 token 恰为轮级 i+o")
        t3 = by_time[1600000]
        self.assertEqual(t3.get("tk"), [1200], "有未入列模型 token 的单入列模型轮仍带 tk")
        self.assertNotEqual(t3["i"] + t3["o"], 1200, "此时轮级合计含未入列 token，不可当该模型 token")

    def test_turn_tk_cap_alignment_nine_models(self):
        """v457 合并前审查补锁（specs/speed-tooltip-v3.md §25.1）：入列帽 8 条时 tk 与 msl 同帽、
        逐条对齐；第 9 个模型的 token 只进轮级 i+o、不进 tk（渲染端按 tk[j] 对 msl[j] 读）。"""
        self.con.execute("insert into session values ('s1','一',null,0,'proj','/w/a')")
        for k in range(9):   # out 递增 → msl 为 out 降序，入列的是 m1..m8
            self.row("c%d" % k, "s1", "t1", 100 + k, 1000, model="m%d" % k)
        self.con.commit()
        t1 = zusage._speed_history(self.con, "s1")["turns"][0]
        self.assertEqual(len(t1["msl"]), 8, "入列帽 8 条")
        self.assertIn("tk", t1, "多模型轮带 tk")
        self.assertEqual(len(t1["tk"]), len(t1["msl"]), "tk 与 msl 同帽、等长")
        self.assertEqual([t1["tk"][j] for j in range(len(t1["msl"]))], [1000 + e[1] for e in t1["msl"]],
                         "tk[j] 与 msl[j] 是同一模型（out 降序），每模型 token=输入+输出")
        self.assertLess(sum(t1["tk"]), t1["i"] + t1["o"], "第 9 个模型（m0，out 最小）未入列：Σtk < 轮级合计")


class SpeedDaysTests(unittest.TestCase):
    """v384（specs/speed-tooltip-v3.md §1.2）：全历史按本地自然日聚合。锁定跨日/空日、
    月末与跨年日界、日级 out/ms/n/turns、每模型 tn、msl 打平五元组（仅 out>0 入列）、
    >8 模型截断 capFlag、truncated 探针与 550 日上限。固定日期用例把
    _SPEED_DAYS_MAX_DAYS 临时放大到 4000，避免 550 日窗口随运行日期推移把 2025 年
    夹具推出窗口（也顺带锁常量是动态读取的）。"""

    def setUp(self):
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SCHEMA)
        self.con.execute("insert into session values ('s1','一',null,0,'proj','/w/a')")
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        zusage._DAYS_CACHE.clear()
        zusage._DAYS_WM.clear()

    def tearDown(self):
        self.con.close()

    @staticmethod
    def ms(y, m, d, hh=12):
        return int(datetime(y, m, d, hh).timestamp() * 1000)

    def row(self, rid, tid, out, gen_ms, completed, model="glm", provider="p"):
        self.con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (rid, "s1", tid, "main_turn", provider, model, "completed", completed - gen_ms - 500,
             completed - gen_ms, completed, 1000, out, 0, 0, 0))

    def bucket(self, sd, date):
        """days[i] = start + i*864e5 的本地日索引（spec §1.2 的下标契约）。"""
        start_date = datetime.fromtimestamp(sd["start"] / 1000).date()
        return sd["days"][(date - start_date).days]

    def test_cross_month_and_year_day_buckets(self):
        old = zusage._SPEED_DAYS_MAX_DAYS
        zusage._SPEED_DAYS_MAX_DAYS = 4000
        try:
            self.row("c1", "t1", 50, 500, self.ms(2025, 11, 30, 23), model="glm")
            self.row("c2", "t2", 60, 600, self.ms(2025, 12, 1, 1), model="glm2")
            self.row("c3", "t3", 70, 700, self.ms(2025, 12, 31, 23), model="glm")
            self.row("c4", "t4", 80, 800, self.ms(2026, 1, 1, 1), model="glm2")
            self.con.commit()
            sd = zusage._speed_days(self.con)
            self.assertEqual(len(sd["days"]), 4000)
            self.assertEqual(sd["v"], 1)
            self.assertEqual(sd["source"], "local")
            self.assertEqual(self.bucket(sd, datetime(2025, 11, 30).date())[:4], [50, 500, 1, 1], "月末 11-30")
            self.assertEqual(self.bucket(sd, datetime(2025, 12, 1).date())[:4], [60, 600, 1, 1], "次月 12-01")
            self.assertEqual(self.bucket(sd, datetime(2025, 12, 31).date())[:4], [70, 700, 1, 1], "年末 12-31")
            self.assertEqual(self.bucket(sd, datetime(2026, 1, 1).date())[:4], [80, 800, 1, 1], "跨年 01-01")
            # msl 为打平五元组序列（新形态，msl[0] 是数字），mIdx 指回 mnames/mkeys 可还原
            b = self.bucket(sd, datetime(2025, 12, 31).date())
            self.assertTrue(all(isinstance(x, int) for x in b[5]), "msl 打平：无内层列表")
            self.assertEqual(sd["mkeys"][b[5][0]], "p\x1fglm")
            self.assertEqual(b[5][:5], [sd["mnames"].index("glm"), 70, 700, 1, 1])
            self.assertFalse(any(self.bucket(sd, datetime(2025, 12, 15).date())), "无数据日为全零桶")
        finally:
            zusage._SPEED_DAYS_MAX_DAYS = old

    def test_empty_days_are_zero_buckets(self):
        today = datetime.now().date()
        base = int(datetime(today.year, today.month, today.day, 10).timestamp() * 1000)
        self.row("d1", "t1", 100, 1000, base - 2 * 86400000)
        self.row("d2", "t2", 100, 1000, base)
        self.con.commit()
        sd = zusage._speed_days(self.con)
        self.assertEqual(len(sd["days"]), 550, "缺省常量下窗口恒 550 日")
        self.assertEqual(self.bucket(sd, today)[:4], [100, 1000, 1, 1])
        self.assertEqual(self.bucket(sd, today - timedelta(days=1)), [0, 0, 0, 0, 0, 0], "空日补零桶")
        self.assertEqual(self.bucket(sd, today - timedelta(days=2))[:4], [100, 1000, 1, 1])
        self.assertEqual(sd["truncated"], 0, "窗口内无更早数据不标截断")

    def test_day_counts_include_invalid_rows_and_model_tn(self):
        now = int(datetime.now().timestamp() * 1000)
        # 同一天：t1 一条有效 + 一条无效（低于下限）；t2/t3 各一条有效 + 一条超上限
        # 无效 → turns=3、n=4、out=150、ms=1500（上下两向无效窗口都只计 n，不计 out/ms）
        self.row("e1", "t1", 100, 1000, now)
        self.row("e2", "t1", 999, 100, now)      # 无效窗口（<MIN_GEN_MS）：n 计入，out/ms 不计
        self.row("e3", "t2", 50, 500, now)
        self.row("e4", "t3", 70, 3600001, now)   # 无效窗口（>1h 上限）：同上，防窗口上限漏网
        self.con.commit()
        sd = zusage._speed_days(self.con)
        b = self.bucket(sd, datetime.fromtimestamp(now / 1000).date())
        self.assertEqual(b[:4], [150, 1500, 4, 3])
        msl_glm = b[5][:5]   # 唯一模型 glm 的打平条目
        self.assertEqual(msl_glm[3], 4, "模型 n=当日该模型已完成行数（含无效窗口行）")
        self.assertEqual(msl_glm[4], 3, "tn=当日含该模型已完成行的 distinct 轮数")

    def test_day_tk_totals_and_per_model_window(self):
        """v457（specs/speed-tooltip-v3.md §25.1/§8）：日桶第 7 位 tk=[tin, tout, 每模型 token]。
        合计恒带（含无效窗口行）；每模型段受帧体积预算约束——恰一个入列模型的日只带
        合计，多模型日只带最近 _SPEED_DAYS_TK_DAYS 天。空日仍 6 个 0，msl 步长不变。"""
        today = datetime.now().date()
        base = int(datetime(today.year, today.month, today.day, 10).timestamp() * 1000)
        win = zusage._SPEED_DAYS_TK_DAYS
        self.assertEqual(win, 90, "每模型段窗口 90 天：帧体积预算（spec §8）按此核定")
        # 今天：两模型日（glm 另有一条无效窗口行）
        self.row("g1", "t1", 100, 1000, base, model="glm")
        self.row("g2", "t1", 999, 100, base, model="glm")
        self.row("g3", "t2", 300, 2000, base, model="glm2")
        # 昨天：单模型日（同模型另有一条无效窗口行）
        self.row("g4", "t3", 50, 500, base - 86400000, model="glm")
        self.row("g5", "t3", 999, 100, base - 86400000, model="glm")
        # 前天：2 个入列模型 + 1 个只有无效窗口行的未入列模型
        self.row("i1", "w1", 100, 1000, base - 2 * 86400000, model="glm")
        self.row("i2", "w2", 300, 2000, base - 2 * 86400000, model="glm2")
        self.row("i3", "w1", 999, 100, base - 2 * 86400000, model="other")
        # 窗口末日内/外各一个两模型日（窗口=最近 win 天：win-1 天前在窗内，win 天前在窗外）
        for off, tag in ((win - 1, "in"), (win, "out")):
            at = base - off * 86400000
            self.row("h1" + tag, "u1", 100, 1000, at, model="glm")
            self.row("h2" + tag, "u2", 300, 2000, at, model="glm2")
        # 窗外：恰一个入列模型、另一模型只有无效窗口行（out=0 不入列）→ 仍只带合计
        far = base - (win + 10) * 86400000
        self.row("j1", "v1", 200, 1000, far, model="glm")
        self.row("j2", "v1", 999, 50, far, model="other")
        self.con.commit()
        sd = zusage._speed_days(self.con)
        names = sd["mnames"]
        b = self.bucket(sd, today)
        self.assertEqual(b[6], [3000, 1399, 1300, 3099], "合计在前，其后与 msl（out 降序）逐条对齐")
        self.assertEqual(names[b[5][0]], "glm2", "msl 首条仍是 out 最大的模型")
        self.assertEqual(len(b[5]), 2 * 5, "msl 打平步长仍为 5（每模型 token 不进 msl）")
        self.assertEqual(self.bucket(sd, today - timedelta(days=1))[6], [2000, 1049],
                         "单模型日只带合计（含无效窗口行 token），不带每模型段")
        b = self.bucket(sd, today - timedelta(days=2))
        self.assertEqual(b[6], [3000, 1399, 1300, 1100],
                         "未入列模型（out=0）的 token 进合计、不进每模型段")
        self.assertEqual(len(b[6]), 2 + len(b[5]) // 5, "每模型段条数 = 入列模型数（msl 五元组数）")
        self.assertEqual(self.bucket(sd, today - timedelta(days=win - 1))[6], [2000, 400, 1300, 1100],
                         "窗口内的多模型日带每模型段")
        self.assertEqual(self.bucket(sd, today - timedelta(days=win))[6], [2000, 400],
                         "窗口外的多模型日只留合计（筛选后该日 token 未知）")
        self.assertEqual(self.bucket(sd, today - timedelta(days=win + 10))[6], [2000, 1199],
                         "窗口外的单入列模型日（含未入列 token）仍只带合计")
        empty = self.bucket(sd, today - timedelta(days=3))
        self.assertEqual(empty, [0, 0, 0, 0, 0, 0], "空日仍 6 个 0（不带 tk）")
        self.assertTrue(all(isinstance(b2[6], list) and all(isinstance(x, int) for x in b2[6])
                            for b2 in sd["days"] if len(b2) > 6), "tk 恒为整数列表（JSON 紧凑）")

    def test_null_turn_id_rows_count_independently(self):
        now = int(datetime.now().timestamp() * 1000)
        # turn_id 为 NULL 的旧行：日级 turns 与模型 tn 都按每行一个独立计次（函数注释即契约；
        # _speed_turns 的 NULL 行按会话归并一组是轮表口径，日桶采用更细的可控口径）
        self.row("f1", None, 100, 1000, now)
        self.row("f2", None, 100, 1000, now + 1000)
        self.con.commit()
        sd = zusage._speed_days(self.con)
        b = self.bucket(sd, datetime.fromtimestamp(now / 1000).date())
        self.assertEqual(b[2], 2)
        self.assertEqual(b[3], 2, "NULL turn_id 行逐行独立计次")
        self.assertEqual(b[5][4], 2, "打平条目第 5 位=tn")

    def test_model_list_capped_at_8_with_exact_totals(self):
        now = int(datetime.now().timestamp() * 1000)
        outs = []
        for i in range(13):
            out = 1000 - i
            self.row("g%d" % i, "tg%d" % i, out, 900 - i, now, model="mx%d" % i)
            outs.append(out)
        self.con.commit()
        sd = zusage._speed_days(self.con)
        b = self.bucket(sd, datetime.fromtimestamp(now / 1000).date())
        self.assertEqual(b[4], 1, "capFlag=1 表示模型列表截断（13 > _SPEED_DAYS_MAX_MODELS=8）")
        self.assertEqual(len(b[5]), 8 * 5, "打平五元组 × 8 个模型")
        self.assertEqual(b[0], sum(outs), "日级 out 不随模型截断失真")
        self.assertEqual(b[2], 13)
        self.assertEqual(b[3], 13)
        self.assertEqual(b[5][1::5], sorted(outs, reverse=True)[:8], "打平 out 槽位按降序取前 8")
        self.assertEqual(b[5][0::5], list(range(8)), "mIdx 与 mnames 前 8 位对齐（降序入列顺序）")

    def test_exactly_8_models_sets_no_capflag(self):
        now = int(datetime.now().timestamp() * 1000)
        for i in range(8):
            self.row("g8_%d" % i, "tg8_%d" % i, 500 - i, 400, now, model="me%d" % i)
        self.con.commit()
        sd = zusage._speed_days(self.con)
        b = self.bucket(sd, datetime.fromtimestamp(now / 1000).date())
        self.assertEqual(b[4], 0, "恰好 8 个 out>0 模型不置 capFlag")
        self.assertEqual(len(b[5]), 8 * 5)

    def test_zero_output_models_excluded_from_model_list(self):
        now = int(datetime.now().timestamp() * 1000)
        # glmz 只有无效窗口行（out=0）：计入日级 n/turns，但不进 msl 身份列表（与
        # _speed_turns「仅 out>0 入列」一致）；身份表仍收集（行在窗口内有桶归属）
        self.row("gz1", "t1", 100, 1000, now, model="glm")
        self.row("gz2", "t2", 999, 100, now, model="glmz")     # 无效窗口 → glmz out=0
        self.row("gz3", "t3", 0, 1000, now, model="glmz")      # 有效窗口但 0 输出 → out 仍 0
        self.con.commit()
        sd = zusage._speed_days(self.con)
        b = self.bucket(sd, datetime.fromtimestamp(now / 1000).date())
        self.assertEqual(b[:4], [100, 1000, 3, 3], "out=0 模型的行仍计入日级 out/ms/n/turns")
        self.assertEqual(len(b[5]), 5, "打平 msl 只含 glm 一个五元组")
        self.assertEqual(sd["mnames"][b[5][0]], "glm")
        self.assertIn("glmz", sd["mnames"], "out=0 模型仍进身份表（其行有桶归属）")

    def test_truncated_probe_and_550_day_cap(self):
        today = datetime.now().date()
        base = int(datetime(today.year, today.month, today.day, 10).timestamp() * 1000)
        self.row("h1", "t1", 100, 1000, base)
        self.row("h2", "t2", 100, 1000, base - 600 * 86400000, model="glm2")   # 早于 550 日窗口
        self.con.commit()
        sd = zusage._speed_days(self.con)
        self.assertEqual(sd["truncated"], 1, "存在早于窗口起点的已完成行置 1")
        self.assertEqual(len(sd["days"]), 550)
        self.assertEqual(sum(d[2] for d in sd["days"]), 1, "窗口前行不进任何日桶")
        self.assertEqual(sum(d[0] for d in sd["days"]), 100)
        self.assertNotIn("glm2", sd["mnames"], "窗口前模型不进身份表（其行无任何桶可引用）")

    def test_same_name_models_split_by_provider_in_days(self):
        now = int(datetime.now().timestamp() * 1000)
        self.row("i1", "t1", 100, 1000, now, model="glm", provider="pa")
        self.row("i2", "t2", 200, 2000, now, model="glm", provider="")
        self.con.commit()
        sd = zusage._speed_days(self.con)
        self.assertEqual(sd["mnames"].count("glm"), 2)
        self.assertEqual(sorted(sd["mkeys"]), ["\x1fglm", "pa\x1fglm"])
        b = self.bucket(sd, datetime.fromtimestamp(now / 1000).date())
        self.assertEqual(len(b[5]), 2 * 5, "同名牌不同 provider 是两个独立打平条目")
        self.assertEqual(b[3], 2, "(sid, turn_id) 复合键：不同轮不归并")


class SpeedDaysFrameTests(unittest.TestCase):
    """v384 门控矩阵（specs/speed-tooltip-v3.md §1.2）：serve 帧与桌面一次性 json 带
    speed_days；远端子查询（ZUSAGE_REMOTE_CHILD=1）与手机 lean 请求不带——开关点与
    include_speed_history 完全一致。夹具沿 SpeedHistoryFrameTests（完整表集防既有异常
    分支掩盖门控）。"""

    def setUp(self):
        zusage._DAYS_CACHE.clear()
        zusage._DAYS_WM.clear()
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        spec = importlib.util.spec_from_file_location("days_frame_schema", ROOT / "tests/test_statusbar_rate.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.con.executescript(mod.SCHEMA)
        self.con.execute("insert into session(id,title) values ('s1','one')")
        # completed_at 取当前时刻（speed_days 只聚合 550 日窗口内的行，1970 年代时间戳
        # 会被窗口起点守卫跳过——这正是 SpeedDaysTests 锁定的行为）
        now = int(time.time() * 1000)
        self.con.execute("""insert into model_usage
            (id,session_id,turn_id,query_source,provider_id,model_id,status,
             started_at,first_token_at,completed_at,input_tokens,output_tokens,
             reasoning_tokens,cache_read_input_tokens,cache_creation_input_tokens)
            values ('a','s1','t1','main_turn','p','glm','completed',?,?,?,100,300,0,0,0)""",
            (now - 4000, now - 3000, now))
        self.con.commit()
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())

    def tearDown(self):
        self.con.close()

    def frame(self, argv, env=None):
        out = io.StringIO()
        with mock.patch.object(zusage, "connect", return_value=self.con), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 1}), \
                mock.patch.dict(os.environ, env or {}, clear=False), \
                mock.patch.object(zusage.sys, "stdout", out):
            zusage.main(argv)
        return json.loads(out.getvalue())

    def test_explicit_include_speed_days_gate(self):
        with mock.patch.object(zusage, "connect", return_value=self.con), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 1}):
            self.assertIn("speed_days", zusage.snapshot("s1", include_speed_days=True))
            self.assertNotIn("speed_days", zusage.snapshot("s1"),
                             "CLI 报表 / MCP / zusage json 缺省不带")

    def test_serve_frame_has_speed_days(self):
        request = json.dumps({"sids": ["s1"], "scopes": []})
        out = io.StringIO()
        with mock.patch.object(zusage, "connect", return_value=self.con), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 1}), \
                mock.patch.object(zusage.sys, "stdout", out), \
                mock.patch.object(zusage.sys, "stdin", io.StringIO(request + "\n")):
            zusage.main(["serve"])
        d = json.loads(out.getvalue())
        sd = d["speed_days"]
        self.assertEqual(sd["v"], 1)
        self.assertEqual(len(sd["days"]), 550)
        self.assertEqual(sum(day[2] for day in sd["days"]), 1)

    def test_desktop_oneshot_json_frame_has_speed_days(self):
        request = json.dumps({"sids": ["s1"], "scopes": []})
        d = self.frame(["json", request])
        self.assertIn("speed_days", d, "常驻回退帧（legacySpawn json）同链携带")

    def test_remote_child_json_keeps_stdout_contract(self):
        d = self.frame(["json", "s1"], {"ZUSAGE_REMOTE_CHILD": "1"})
        self.assertNotIn("speed_days", d, "远端子查询 stdout 不夹带桌面增强字段")
        self.assertNotIn("error", d)

    def test_lean_serve_frame_omits_speed_days(self):
        request = json.dumps({"sids": ["s1"], "scopes": [], "lean": True})
        out = io.StringIO()
        with mock.patch.object(zusage, "connect", return_value=self.con), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 1}), \
                mock.patch.object(zusage.sys, "stdout", out), \
                mock.patch.object(zusage.sys, "stdin", io.StringIO(request + "\n")):
            zusage.main(["serve"])
        d = json.loads(out.getvalue())
        self.assertNotIn("speed_days", d, "手机中继 lean 请求不计算日桶帧")

    def test_lean_oneshot_json_frame_omits_speed_days(self):
        request = json.dumps({"sids": ["s1"], "scopes": [], "lean": True})
        d = self.frame(["json", request])
        self.assertNotIn("speed_days", d, "常驻回退的一次性 json 复用同一 lean 请求")


class SpeedDaysCacheTests(unittest.TestCase):
    """v384：_speed_days_cached/_speed_days_safe 镜像轮表缓存语义——TTL 过期后水位未变
    续用、水位变重算、扫描失败 50ms 重试后回退最近成功帧（stale 上限共用）。水位需要
    真实文件库身份，用临时目录文件库（内存库 _db_cache_key=None 走不缓存分支）。"""

    def setUp(self):
        zusage._DAYS_CACHE.clear()
        zusage._DAYS_WM.clear()
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)
        self.con = sqlite3.connect(str(Path(self.td.name) / "db.sqlite"))
        self.addCleanup(self.con.close)
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SCHEMA)
        self.con.execute("insert into session values ('s1','一',null,0,'proj','/w/a')")
        self.n = 0
        self.add_row()
        self.addCleanup(zusage._DAYS_CACHE.clear)
        self.addCleanup(zusage._DAYS_WM.clear)

    def add_row(self, model="glm"):
        self.n += 1
        # completed_at 取当前时刻：speed_days 只聚合窗口内行，epoch 初期的行会产生空帧，
        # 而空帧不延长水位（镜像 _speed_history_cached 语义）会让续用用例失去前提
        now = int(time.time() * 1000)
        self.con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ("r%d" % self.n, "s1", "t%d" % self.n, "main_turn", "p", model, "completed",
             now - 2000, now - 1000, now, 60, 30, 0, 0, 0))
        self.con.commit()

    @staticmethod
    def expire(cache, key, ms):
        ts, val = cache[key]
        cache[key] = (ts - ms, val)

    def test_cached_reuses_until_watermark_changes(self):
        calls = []
        real = zusage._speed_days

        def counting(con):
            calls.append(1)
            return real(con)

        zusage._speed_days = counting
        self.addCleanup(setattr, zusage, "_speed_days", real)
        key = zusage._db_cache_key(self.con)
        zusage._speed_days_cached(self.con)
        self.assertEqual(len(calls), 1)
        self.expire(zusage._DAYS_CACHE, key, zusage._SPEED_HISTORY_TTL_MS + 1)
        zusage._speed_days_cached(self.con)
        self.assertEqual(len(calls), 1, "TTL 过期但水位未变：续用")
        self.expire(zusage._DAYS_CACHE, key, 1)
        self.add_row()   # 新请求完成 → 水位变 → 立即重算
        zusage._speed_days_cached(self.con)
        self.assertEqual(len(calls), 2, "水位变：重算")

    def test_safe_falls_back_to_recent_success(self):
        with mock.patch.object(zusage, "_speed_days_cached",
                               side_effect=sqlite3.OperationalError("database is locked")):
            self.assertIsNone(zusage._speed_days_safe(self.con), "无任何成功值时仍降级 None")
        good = zusage._speed_days(self.con)
        zusage._DAYS_CACHE.clear()
        zusage._DAYS_CACHE[("k",)] = (int(time.time() * 1000), good)
        with mock.patch.object(zusage, "_speed_days_cached",
                               side_effect=sqlite3.OperationalError("database is locked")):
            self.assertIs(zusage._speed_days_safe(self.con), good, "扫描失败回退最近成功日桶帧")
        zusage._DAYS_CACHE[("k",)] = (int(time.time() * 1000) - zusage._SPEED_HISTORY_STALE_MS - 1000, good)
        with mock.patch.object(zusage, "_speed_days_cached",
                               side_effect=sqlite3.OperationalError("database is locked")):
            self.assertIsNone(zusage._speed_days_safe(self.con), "超过 stale 上限不回退陈旧值")


class SpeedHistoryRevTests(unittest.TestCase):
    """规则 27（specs/perf-lag-reduction.md）：桌面快照帧带 speed_history_rev——同一常驻进程内
    「值被重算才变、命中缓存不变」，降级省略时一并省略；CLI 报表 / MCP / 远端子查询不带。
    文件库才有缓存（内存库逐帧真算），这里用临时文件库 + 完整夹具表结构。"""

    def setUp(self):
        spec = importlib.util.spec_from_file_location("frame_schema_rev", ROOT / "tests/test_statusbar_rate.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        td = tempfile.TemporaryDirectory(prefix="zusage-sh-rev-")
        self.addCleanup(td.cleanup)                      # LIFO：先关连接再删目录（Windows 文件占用）
        self.con = sqlite3.connect(str(Path(td.name) / "db.sqlite"))
        self.addCleanup(self.con.close)
        self.con.row_factory = sqlite3.Row
        self.con.executescript(mod.SCHEMA)
        self.schema = mod.SCHEMA
        self.con.execute("insert into session(id,title) values ('s1','one')")
        self.add_usage("a", "t1")
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        for name in ("_AGG_CACHE", "_AGG_WM", "_SPEED_CACHE", "_SPEED_WM", "_DAYS_CACHE", "_DAYS_WM",
                     "_PROJ_CACHE", "_PROJ_WM", "_REV_MEM"):
            getattr(zusage, name).clear()

    def add_usage(self, rid, tid):
        self.con.execute("""insert into model_usage
            (id,session_id,turn_id,query_source,provider_id,model_id,status,
             started_at,first_token_at,completed_at,input_tokens,output_tokens,
             reasoning_tokens,cache_read_input_tokens,cache_creation_input_tokens)
            values (?,'s1',?,'main_turn','p','glm','completed',1000,1100,5000,100,300,0,0,0)""", (rid, tid))
        self.con.commit()

    def snap(self, **kw):
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 1}):
            return zusage.snapshot("s1", serve_con=self.con, **kw)

    def expire_speed_cache(self):
        (key,), = [(k,) for k in zusage._SPEED_CACHE]
        ts, val = zusage._SPEED_CACHE[key]
        zusage._SPEED_CACHE[key] = (ts - zusage._SPEED_HISTORY_TTL_MS - 1, val)

    def test_desktop_frame_carries_rev_and_other_links_do_not(self):
        d = self.snap(include_speed_history=True)
        self.assertIsInstance(d["speed_history_rev"], str)
        self.assertGreater(len(d["speed_history_rev"]), 8)
        self.assertNotIn("speed_history_rev", self.snap(), "CLI 报表 / MCP / 远端子查询 stdout 契约不变")
        self.assertNotIn("speed_history_rev", zusage.render_current(self.con))

    def test_rev_stable_on_cache_hit_and_changes_on_recompute(self):
        first = self.snap(include_speed_history=True)
        second = self.snap(include_speed_history=True)
        self.assertEqual(first["speed_history_rev"], second["speed_history_rev"], "TTL 内命中缓存：rev 不变")
        self.assertIs(first["speed_history"], second["speed_history"])
        self.expire_speed_cache()
        third = self.snap(include_speed_history=True)
        self.assertEqual(third["speed_history_rev"], first["speed_history_rev"],
                         "TTL 过期但水位未变（流式期间 model_usage 恒定）：续用缓存，rev 不变")
        self.add_usage("b", "t2")                        # 新请求落库：水位变化
        self.expire_speed_cache()
        fourth = self.snap(include_speed_history=True)
        self.assertNotEqual(fourth["speed_history_rev"], first["speed_history_rev"], "重算即换代")
        self.assertIsNot(fourth["speed_history"], second["speed_history"])
        self.assertGreater(len(fourth["speed_history"]["turns"]), len(second["speed_history"]["turns"]))

    def test_stale_fallback_keeps_the_old_rev(self):
        first = self.snap(include_speed_history=True)
        with mock.patch.object(zusage, "_speed_history_cached",
                               side_effect=sqlite3.OperationalError("database is locked")):
            second = self.snap(include_speed_history=True)
        self.assertIs(second["speed_history"], first["speed_history"], "扫描失败回退最近成功轮表")
        self.assertEqual(second["speed_history_rev"], first["speed_history_rev"], "回退旧对象沿用旧 rev")

    def test_degraded_frame_omits_field_and_rev(self):
        first = self.snap(include_speed_history=True)
        zusage._SPEED_CACHE.clear()                      # 无可回退的成功轮表
        with mock.patch.object(zusage, "_speed_history_cached",
                               side_effect=sqlite3.OperationalError("database is locked")):
            d = self.snap(include_speed_history=True)
        self.assertNotIn("speed_history", d)
        self.assertNotIn("speed_history_rev", d, "降级省略时 rev 一并省略，主进程不会把缺失说成未变")
        self.assertIn("speed_history_rev", first)

    def test_memory_db_recomputes_every_frame_so_rev_changes(self):
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        con.executescript(self.schema)                   # 完整表结构：简化 SCHEMA 会让 snapshot 走既有异常分支
        zusage._SPEED_CACHE.clear()                      # 清掉文件库缓存键：内存库不缓存，逐帧真算
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 1}):
            a = zusage.snapshot("s1", serve_con=con, include_speed_history=True)
            b = zusage.snapshot("s1", serve_con=con, include_speed_history=True)
        con.close()
        self.assertIn("speed_history_rev", a)
        self.assertNotEqual(a["speed_history_rev"], b["speed_history_rev"], "内存库不缓存、逐帧真算")


class SpeedDaysRevTests(unittest.TestCase):
    """规则 27（WP6 扩展）：桌面快照帧带 speed_days_rev——与 speed_history_rev 同款语义：
    同一常驻进程内「值被重算才变、命中缓存/水位续用不变」，降级省略时一并省略；
    CLI 报表 / MCP / 远端子查询 / lean 的 stdout 契约不新增。"""

    def setUp(self):
        spec = importlib.util.spec_from_file_location("frame_schema_sd_rev", ROOT / "tests/test_statusbar_rate.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        td = tempfile.TemporaryDirectory(prefix="zusage-sd-rev-")
        self.addCleanup(td.cleanup)                      # LIFO：先关连接再删目录（Windows 文件占用）
        self.con = sqlite3.connect(str(Path(td.name) / "db.sqlite"))
        self.addCleanup(self.con.close)
        self.con.row_factory = sqlite3.Row
        self.con.executescript(mod.SCHEMA)
        self.con.execute("insert into session(id,title) values ('s1','one')")
        self.add_usage("a", "t1")
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        for name in ("_AGG_CACHE", "_AGG_WM", "_SPEED_CACHE", "_SPEED_WM", "_DAYS_CACHE", "_DAYS_WM",
                     "_PROJ_CACHE", "_PROJ_WM", "_REV_MEM"):
            getattr(zusage, name).clear()

    def add_usage(self, rid, tid):
        # completed_at 取当前时刻：speed_days 只聚合 550 日窗口内的行，1970 年代时间戳
        # 不进任何日桶、水位不登记（wm pop），TTL 过期必重算——与门控用例同款口径。
        now = int(time.time() * 1000)
        self.con.execute("""insert into model_usage
            (id,session_id,turn_id,query_source,provider_id,model_id,status,
             started_at,first_token_at,completed_at,input_tokens,output_tokens,
             reasoning_tokens,cache_read_input_tokens,cache_creation_input_tokens)
            values (?,'s1',?,'main_turn','p','glm','completed',?,?,?,100,300,0,0,0)""",
            (rid, tid, now - 4000, now - 3000, now))
        self.con.commit()

    def snap(self, **kw):
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 1}):
            return zusage.snapshot("s1", serve_con=self.con, **kw)

    def expire_days_cache(self):
        (key,), = [(k,) for k in zusage._DAYS_CACHE]
        ts, val = zusage._DAYS_CACHE[key]
        zusage._DAYS_CACHE[key] = (ts - zusage._SPEED_HISTORY_TTL_MS - 1, val)

    def test_desktop_frame_carries_rev_and_other_links_do_not(self):
        d = self.snap(include_speed_days=True)
        self.assertIsInstance(d["speed_days_rev"], str)
        self.assertGreater(len(d["speed_days_rev"]), 8)
        self.assertNotIn("speed_days_rev", self.snap(),
                         "CLI 报表 / MCP / 远端子查询（不带桌面增强字段）stdout 契约不新增 rev")
        self.assertNotIn("speed_days_rev", zusage.render_current(self.con))

    def test_rev_stable_on_cache_hit_and_changes_on_recompute(self):
        first = self.snap(include_speed_days=True)
        second = self.snap(include_speed_days=True)
        self.assertEqual(first["speed_days_rev"], second["speed_days_rev"], "TTL 内命中缓存：rev 不变")
        self.assertIs(first["speed_days"], second["speed_days"], "缓存命中返回同一对象（主进程 _ref 判等基础）")
        self.expire_days_cache()
        third = self.snap(include_speed_days=True)
        self.assertEqual(third["speed_days_rev"], first["speed_days_rev"],
                         "TTL 过期但水位未变（流式期间 model_usage 恒定）：续用缓存，rev 不变")
        self.add_usage("b", "t2")                        # 新请求落库：水位变化
        self.expire_days_cache()
        fourth = self.snap(include_speed_days=True)
        self.assertNotEqual(fourth["speed_days_rev"], first["speed_days_rev"], "重算即换代")
        self.assertIsNot(fourth["speed_days"], second["speed_days"])

    def test_stale_fallback_keeps_the_old_rev(self):
        first = self.snap(include_speed_days=True)
        with mock.patch.object(zusage, "_speed_days_cached",
                               side_effect=sqlite3.OperationalError("database is locked")):
            second = self.snap(include_speed_days=True)
        self.assertIs(second["speed_days"], first["speed_days"], "查询失败回退最近成功日桶帧")
        self.assertEqual(second["speed_days_rev"], first["speed_days_rev"], "回退旧对象沿用旧 rev")

    def test_degraded_frame_omits_field_and_rev(self):
        first = self.snap(include_speed_days=True)
        zusage._DAYS_CACHE.clear()                       # 无可回退的成功日桶
        with mock.patch.object(zusage, "_speed_days_cached",
                               side_effect=sqlite3.OperationalError("database is locked")):
            d = self.snap(include_speed_days=True)
        self.assertNotIn("speed_days", d)
        self.assertNotIn("speed_days_rev", d, "降级省略时 rev 一并省略，主进程不会把缺失说成未变")
        self.assertIn("speed_days_rev", first)

    def test_lean_and_remote_child_gating_keeps_rev_out(self):
        # lean / 远端子查询在 serve/json 入口即不含 speed_days（既有门控用例锁定字段本身），
        # 这里锁定同一门控下 rev 也不可能出现：快照形参不开就没有装配点。
        with mock.patch.object(zusage.os, "environ", {k: v for k, v in zusage.os.environ.items()
                                                      if k != "ZUSAGE_REMOTE_CHILD"}):
            d = self.snap()
        self.assertNotIn("speed_days", d)
        self.assertNotIn("speed_days_rev", d)


class RevNonceTests(unittest.TestCase):
    """rev 的进程启动随机量：两个进程代际即使计数都从 1 起算也不得撞号（真子进程对照见
    tests/test_serve_stdio.py）。"""

    def setUp(self):
        self.saved = (zusage._REV_NONCE, zusage._REV_SEQ, dict(zusage._REV_MEM))
        self.addCleanup(self.restore)
        zusage._REV_MEM.clear()
        zusage._REV_NONCE, zusage._REV_SEQ = None, 0

    def restore(self):
        zusage._REV_NONCE, zusage._REV_SEQ = self.saved[0], self.saved[1]
        zusage._REV_MEM.clear()
        zusage._REV_MEM.update(self.saved[2])

    def test_nonce_separates_process_generations(self):
        a = zusage._rev_new("speed_history", {"a": 1})
        zusage._REV_NONCE, zusage._REV_SEQ = None, 0    # 模拟另一个常驻进程从零起算
        b = zusage._rev_new("speed_history", {"a": 1})
        self.assertNotEqual(a, b)
        self.assertEqual(a.rsplit(".", 1)[1], b.rsplit(".", 1)[1], "两代计数相同，差异只来自 nonce")
        self.assertNotEqual(a.rsplit(".", 1)[0], b.rsplit(".", 1)[0])

    def test_rev_registry_is_bounded_and_identity_keyed(self):
        objs = [{"i": i} for i in range(zusage._REV_MEM_MAX + 2)]
        revs = [zusage._rev_new("speed_history", o) for o in objs]
        self.assertEqual(len(set(revs)), len(revs), "每次真算都是新 rev")
        self.assertLessEqual(len(zusage._REV_MEM["speed_history"]), zusage._REV_MEM_MAX, "登记表有界")
        self.assertEqual(zusage._rev_of("speed_history", objs[-1]), revs[-1], "在表对象按身份取回原 rev")
        late = zusage._rev_of("speed_history", objs[0])  # 已被逐出登记表：重新分配，只会多送一次全量
        self.assertNotIn(late, revs)
        self.assertIsNone(zusage._rev_of("speed_history", None))
        self.assertEqual(zusage._with_rev("speed_history", None), {})


if __name__ == "__main__":
    unittest.main()
