# -*- coding: utf-8 -*-
"""RaxBox Performance P3 追踪算法（A04，冻结 §2/§3，T16/T17）。

对账基准（P3 接口冻结 §2 wire 增量 / §3 算法规格）：
- tests/helpers/perf_scenarios.json 的 trace_kpi 手算期望逐值断言（Python 与 JS 镜像各自
  对账；①并行同类 ②mixed 5+4+3+3=15（T16 名条）③同边界 peak ⑧partial 不假全量等）；
- _perf_trace_path 的手算 golden：proven 关键路径（接力非重叠、blocking=路径和）、
  ④环 ⑤悬空 ⑥跨钟 ⑦join 证据不足四类降级（slow_branch=完成最晚者所在轮）；
- op 级接线（合成夹具）：turn scope 的 KPI 六桶与手算逐值相等、include_kpi=false 不带
  两键、扫描帽 → kpi.coverage=partial＋coverage.truncated（T17）、每页 KPI 同值。

全部合成数据（tests/helpers/perf_fixture.py），不读真实用户库。
运行：python3 -B -m unittest tests.test_perf_trace_algo
"""
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tests.helpers import perf_fixture as fx  # noqa: E402
from tests.helpers.py_test_support import load_module  # noqa: E402

zusage = load_module("perf_trace_algo_zusage", REPO / "zusage.py")
SCN = fx.scenarios()

SIX_BUCKETS = ("gen_ms", "wait_ms", "tool_ms", "other_ms", "overlap_ms", "unknown_ms")


def kpi_case(case):
    """scenario 条目 → _perf_trace_kpi 实参（wall/truncated 可省）。"""
    return (case["items"], case.get("wall"), case.get("truncated", False))


class TraceKpiScenarioTests(unittest.TestCase):
    """trace_kpi 手算 golden：六桶互斥、和==wall（complete）、峰值同刻先 end 后 start。"""

    def test_scenarios_match_hand_computed(self):
        for key, case in SCN["trace_kpi"].items():
            if key == "notice":
                continue
            got = zusage._perf_trace_kpi(*kpi_case(case))
            want = case["expected"]
            self.assertEqual(got["wall_ms"], want["wall_ms"], key)
            self.assertEqual(got["working_ms"], want["working_ms"], key)
            self.assertEqual(got["active_ms"], want["active_ms"], key)
            self.assertEqual(got["peak"], want["peak"], key)
            self.assertEqual(got["coverage"], want["coverage"], key)
            for bucket in SIX_BUCKETS:
                self.assertEqual(got["buckets"][bucket], want["buckets"][bucket], (key, bucket))
            if want["coverage"] == "complete":
                self.assertEqual(sum(got["buckets"].values()), got["wall_ms"],
                                 "覆盖完整时六桶之和必须等于墙钟（%s）" % key)

    def test_parallel_same_cat_is_golden_1(self):
        """冻结 §3-3 ①：[0,15)∪[5,20) → wall20/working30/active20/overlap10/peak2，
        同类则独占 10＋重叠 10（不是各 15）。"""
        got = zusage._perf_trace_kpi([(0, 15000, "gen", "a1"), (5000, 20000, "gen", "a2")])
        self.assertEqual(got["wall_ms"], 20000)
        self.assertEqual((got["working_ms"], got["active_ms"]), (30000, 20000))
        self.assertEqual((got["buckets"]["gen_ms"], got["buckets"]["overlap_ms"]), (10000, 10000))
        self.assertEqual(got["peak"], 2)

    def test_mixed_wall15_is_t16_named_case(self):
        """T16 名条（冻结 §3-4）：mixed 5+4+3+3=15——生成独占 5／工具独占 4／重叠 3／
        未知 3，不是 8+7=15 的朴素相加。"""
        got = zusage._perf_trace_kpi([(0, 8000, "gen", "g1"), (5000, 12000, "tool", "t1")],
                                     wall=(0, 15000))
        self.assertEqual(got["buckets"],
                         {"gen_ms": 5000, "wait_ms": 0, "tool_ms": 4000, "other_ms": 0,
                          "overlap_ms": 3000, "unknown_ms": 3000})
        self.assertEqual(sum(got["buckets"].values()), 15000)
        self.assertEqual(got["peak"], 2)

    def test_same_boundary_peak_not_inflated(self):
        """冻结 §3-3 ③：end,end,start 同刻——先结束后开始，峰值 2 不虚高成 3，
        且与输入顺序无关（乱序喂入结果一致）。"""
        items = [(0, 5000, "gen", "x1"), (0, 5000, "gen", "x2"), (5000, 10000, "gen", "x3")]
        self.assertEqual(zusage._perf_trace_kpi(items)["peak"], 2)
        self.assertEqual(zusage._perf_trace_kpi(list(reversed(items)))["peak"], 2)

    def test_partial_gap_not_claimed_as_unknown(self):
        """冻结 §3-3 ⑧：截断（或任何排除）→ partial，墙内空档不入桶——六桶和 < wall
        （差值=未覆盖），不拿 unknown 冒充「看全了」。"""
        got = zusage._perf_trace_kpi([(0, 8000, "gen", "g1")], wall=(0, 15000), truncated=True)
        self.assertEqual(got["coverage"], "partial")
        self.assertEqual(sum(got["buckets"].values()), 8000)
        self.assertLess(sum(got["buckets"].values()), got["wall_ms"])

    def test_complete_gap_is_unknown(self):
        """同形状但无截断：空档入 unknown_ms、六桶和==wall——与 ⑧ 恰好反向（变异点）。"""
        got = zusage._perf_trace_kpi([(0, 8000, "gen", "g1")], wall=(0, 15000))
        self.assertEqual(got["coverage"], "complete")
        self.assertEqual(got["buckets"]["unknown_ms"], 7000)
        self.assertEqual(sum(got["buckets"].values()), 15000)


class TraceKpiCounterexampleTests(unittest.TestCase):
    """重复 id、越界裁剪、退化墙钟、非有限、空输入——逐因排除或降级。"""

    def test_duplicate_id_deduped_from_working(self):
        """working 去重（同 id 只认第一条）：重复喂同 id 不翻倍，并置 partial。"""
        got = zusage._perf_trace_kpi([(0, 5000, "gen", "d"), (5000, 10000, "gen", "d")])
        self.assertEqual(got["working_ms"], 5000)
        self.assertEqual(got["coverage"], "partial")

    def test_working_can_exceed_wall(self):
        """working 是原时长之和，可以大于墙钟（并行口径）；active 是并集。"""
        got = zusage._perf_trace_kpi([(0, 15000, "gen", "a"), (5000, 20000, "gen", "b")])
        self.assertGreater(got["working_ms"], got["wall_ms"])
        self.assertEqual(got["active_ms"], got["wall_ms"])

    def test_outside_wall_excluded_and_clipped_marks_partial(self):
        got = zusage._perf_trace_kpi([(0, 500, "tool"), (2000, 3000, "gen"), (9000, 11000, "tool")],
                                     wall=(1000, 10000))
        self.assertEqual(got["coverage"], "partial")
        self.assertEqual((got["buckets"]["gen_ms"], got["buckets"]["tool_ms"]), (1000, 1000))
        self.assertEqual(got["working_ms"], 3500)   # 原时长和：500+1000+2000（未裁剪）
        self.assertEqual(got["active_ms"], 2000)

    def test_degenerate_wall_falls_back_to_envelope(self):
        """hi≤lo 不修不猜：视同缺墙、退叶子包络并标 partial（真实 0 不冒充完整覆盖）。"""
        got = zusage._perf_trace_kpi([(0, 5000, "gen")], wall=(3000, 3000))
        self.assertEqual(got["wall_ms"], 5000)   # 包络兜底
        self.assertEqual(got["coverage"], "partial")

    def test_wall_none_with_no_items_is_null(self):
        """两皆无 → wall None、active 0（冻结 §2：不造墙钟）。"""
        got = zusage._perf_trace_kpi([])
        self.assertIsNone(got["wall_ms"])
        self.assertEqual((got["working_ms"], got["active_ms"], got["peak"]), (0, 0, 0))

    def test_non_finite_and_negative_excluded(self):
        got = zusage._perf_trace_kpi([(float("nan"), 100, "gen"), (0, float("inf"), "gen"),
                                      (200, 100, "gen"), (-1, 100, "gen"), (None, 5, "gen"),
                                      (300, 400, "gen", "ok")])
        self.assertEqual(got["coverage"], "partial")
        self.assertEqual((got["working_ms"], got["buckets"]["gen_ms"]), (100, 100))

    def test_unknown_input_category_maps_to_other_bucket(self):
        """表外类目归 other（与 _perf_intervals 同款），不进 unknown——unknown 桶只装
        unknown 类独占与完整知识下的真空闲。"""
        got = zusage._perf_trace_kpi([(0, 1000, "generation")], wall=(0, 1000))
        self.assertEqual((got["buckets"]["other_ms"], got["buckets"]["unknown_ms"]), (1000, 0))

    def test_buckets_sum_equals_active_when_partial(self):
        """partial 时桶里只有活动时长：六桶之和==active_ms（空档一律不入桶）。"""
        got = zusage._perf_trace_kpi([(0, 5000, "gen", "a"), (5000, 9000, "tool", "b")],
                                     wall=(0, 12000), truncated=True)
        self.assertEqual(sum(got["buckets"].values()), got["active_ms"])


class TracePathGoldenTests(unittest.TestCase):
    """_perf_trace_path 手算 golden：proven 关键路径与四类降级（冻结 §3-2）。"""

    def test_proven_chain_blocking_is_non_overlapping_sum(self):
        """轮内接力（u.end ≤ v.start 才算先后）：r1→tool→r2，blocking=5000+7000+5000。
        重叠的叶子接不上（变异点：去掉接力门槛会把重叠时长也加进去）。"""
        turns = [{"turn_id": "T", "start": 0, "end": 20000,
                  "leaves": [{"id": "req:r1", "start": 0, "end": 5000},
                             {"id": "tool:t1", "start": 5000, "end": 12000},
                             {"id": "req:r2", "start": 15000, "end": 20000}],
                  "agents": []}]
        got = zusage._perf_trace_path(turns, [])
        self.assertEqual(got["status"], "proven")
        self.assertIsNone(got["reason"])
        self.assertEqual(got["nodes"], ["req:r1", "tool:t1", "req:r2"])
        self.assertEqual(got["blocking_ms"], 17000)
        self.assertEqual(got["edges"], [])
        self.assertIsNone(got["slow_branch_turn_id"])

    def test_overlapping_leaves_do_not_chain(self):
        """并行叶子不成路径：blocking=最重单节点，不是朴素相加 20000。"""
        turns = [{"turn_id": "T", "start": 0, "end": 15000,
                  "leaves": [{"id": "a", "start": 0, "end": 10000},
                             {"id": "b", "start": 5000, "end": 15000}],
                  "agents": []}]
        got = zusage._perf_trace_path(turns, [])
        self.assertEqual(got["blocking_ms"], 10000)
        self.assertEqual(len(got["nodes"]), 1)

    def test_proven_with_agent_via_spawn_join(self):
        """spawn＋join 把子代理织进路径：r1(0-5k)→A(5k-14k)→r2(15k-20k)，
        blocking=19000、nodes 按路径顺序、edges 含核对过的两条证据边。"""
        turns = [{"turn_id": "T", "start": 0, "end": 25000,
                  "leaves": [{"id": "req:r1", "start": 0, "end": 5000},
                             {"id": "req:r2", "start": 15000, "end": 20000}],
                  "agents": [{"id": "agent:A", "start": 5000, "end": 14000}]}]
        links = [{"type": "spawn", "from": "turn:T", "to": "agent:A"},
                 {"type": "join", "from": "agent:A", "to": "req:r2"}]
        got = zusage._perf_trace_path(turns, links)
        self.assertEqual(got["status"], "proven")
        self.assertEqual(got["nodes"], ["req:r1", "agent:A", "req:r2"])
        self.assertEqual(got["blocking_ms"], 19000)
        self.assertEqual(got["edges"], [
            {"type": "join", "from": "agent:A", "to": "req:r2"},
            {"type": "spawn", "from": "turn:T", "to": "agent:A"}])

    def test_path_takes_heavier_branch(self):
        """两个并行分支：路径取更重的 A2（r1→A2→r2=17000），A1 不硬塞进路径——
        最长路按权重选分支，不是按派出顺序。"""
        turns = [{"turn_id": "T", "start": 0, "end": 25000,
                  "leaves": [{"id": "req:r1", "start": 0, "end": 5000},
                             {"id": "req:r2", "start": 15000, "end": 20000}],
                  "agents": [{"id": "agent:A1", "start": 5000, "end": 8000},
                             {"id": "agent:A2", "start": 5000, "end": 12000}]}]
        links = [{"type": "spawn", "from": "turn:T", "to": "agent:A1"},
                 {"type": "spawn", "from": "turn:T", "to": "agent:A2"},
                 {"type": "join", "from": "agent:A2", "to": "req:r2"}]
        got = zusage._perf_trace_path(turns, links)
        self.assertEqual(got["nodes"], ["req:r1", "agent:A2", "req:r2"])
        self.assertEqual(got["blocking_ms"], 17000)

    def test_golden_4_cycle_degrades(self):
        """④ 环 a→b→a：degraded:cycle（环检测先于 join 证据核对）。"""
        turns = [{"turn_id": "T", "start": 0, "end": 100,
                  "leaves": [{"id": "a", "start": 0, "end": 50},
                             {"id": "b", "start": 50, "end": 100}], "agents": []}]
        links = [{"type": "join", "from": "a", "to": "b"},
                 {"type": "join", "from": "b", "to": "a"}]
        got = zusage._perf_trace_path(turns, links)
        self.assertEqual((got["status"], got["reason"]), ("degraded", "cycle"))
        self.assertEqual((got["nodes"], got["edges"], got["blocking_ms"]), ([], [], None))
        self.assertEqual(got["slow_branch_turn_id"], "T")

    def test_golden_5_dangling_degrades(self):
        """⑤ 悬空边（端点不在任何轮组里）：degraded:dangling。"""
        turns = [{"turn_id": "T", "start": 0, "end": 100,
                  "leaves": [{"id": "a", "start": 0, "end": 50}], "agents": []}]
        got = zusage._perf_trace_path(turns, [{"type": "spawn", "from": "turn:T",
                                               "to": "agent:ghost"}])
        self.assertEqual((got["status"], got["reason"]), ("degraded", "dangling"))

    def test_golden_6_cross_clock_degrades(self):
        """⑥ 跨钟：link 自带 skew 超 5min → degraded:cross_clock（不判先后）。"""
        turns = [{"turn_id": "T", "start": 0, "end": 20000,
                  "leaves": [{"id": "req:r1", "start": 0, "end": 5000}],
                  "agents": [{"id": "agent:A", "start": 5000, "end": 14000}]}]
        got = zusage._perf_trace_path(turns, [{"type": "spawn", "from": "turn:T",
                                               "to": "agent:A", "skew_ms": 400000}])
        self.assertEqual((got["status"], got["reason"]), ("degraded", "cross_clock"))

    def test_agent_predating_turn_beyond_skew_is_cross_clock(self):
        """子会话先于父轮 5min 以上：同一跨钟降级（时钟不可比，不判先后）。"""
        turns = [{"turn_id": "T", "start": 400000, "end": 420000,
                  "leaves": [{"id": "req:r1", "start": 400000, "end": 405000}],
                  "agents": [{"id": "agent:A", "start": 0, "end": 5000}]}]
        got = zusage._perf_trace_path(turns, [{"type": "spawn", "from": "turn:T",
                                               "to": "agent:A"}])
        self.assertEqual((got["status"], got["reason"]), ("degraded", "cross_clock"))

    def test_golden_7_join_evidence_insufficient_degrades(self):
        """⑦ join 证据不足：接力叶子不晚于最晚结束的子会话 → degraded，
        slow_branch=完成最晚的叶子所在轮（这里 r2 到 20000 最晚，在 T）。"""
        turns = [{"turn_id": "T", "start": 0, "end": 30000,
                  "leaves": [{"id": "req:r1", "start": 0, "end": 5000},
                             {"id": "req:r2", "start": 12000, "end": 20000}],
                  "agents": [{"id": "agent:A1", "start": 5000, "end": 9000},
                             {"id": "agent:A2", "start": 5000, "end": 15000}]}]
        links = [{"type": "spawn", "from": "turn:T", "to": "agent:A1"},
                 {"type": "spawn", "from": "turn:T", "to": "agent:A2"}]
        got = zusage._perf_trace_path(turns, links)
        self.assertEqual((got["status"], got["reason"]), ("degraded", "unknown_edge"))
        self.assertEqual(got["slow_branch_turn_id"], "T")
        self.assertEqual((got["nodes"], got["edges"], got["blocking_ms"]), ([], [], None))

    def test_tied_latest_end_is_unprovable(self):
        """并列最晚：说不清是谁的决定 → 证据不足降级（不掷硬币选分支）。"""
        turns = [{"turn_id": "T", "start": 0, "end": 30000,
                  "leaves": [{"id": "req:r1", "start": 0, "end": 5000},
                             {"id": "req:r2", "start": 16000, "end": 20000}],
                  "agents": [{"id": "agent:A1", "start": 5000, "end": 15000},
                             {"id": "agent:A2", "start": 6000, "end": 15000}]}]
        links = [{"type": "spawn", "from": "turn:T", "to": "agent:A1"},
                 {"type": "spawn", "from": "turn:T", "to": "agent:A2"}]
        got = zusage._perf_trace_path(turns, links)
        self.assertEqual((got["status"], got["reason"]), ("degraded", "unknown_edge"))

    def test_provable_join_missing_edge_degrades(self):
        """可证的 join 缺边（调用方与证据规则不一致）→ 降级，不替调用方造边。"""
        turns = [{"turn_id": "T", "start": 0, "end": 25000,
                  "leaves": [{"id": "req:r1", "start": 0, "end": 5000},
                             {"id": "req:r2", "start": 15000, "end": 20000}],
                  "agents": [{"id": "agent:A", "start": 5000, "end": 14000}]}]
        got = zusage._perf_trace_path(turns, [{"type": "spawn", "from": "turn:T",
                                               "to": "agent:A"}])
        self.assertEqual((got["status"], got["reason"]), ("degraded", "unknown_edge"))

    def test_unknown_edge_type_and_wrong_join_degrade(self):
        """类型表外的边 → unknown_edge；join 指到非证据规则推出的那条 → 同样降级。"""
        turns = [{"turn_id": "T", "start": 0, "end": 20000,
                  "leaves": [{"id": "req:r1", "start": 0, "end": 5000}],
                  "agents": [{"id": "agent:A", "start": 5000, "end": 14000}]}]
        got = zusage._perf_trace_path(turns, [{"type": "retry", "from": "turn:T",
                                               "to": "agent:A"}])
        self.assertEqual(got["reason"], "unknown_edge")
        got = zusage._perf_trace_path(turns, [
            {"type": "spawn", "from": "turn:T", "to": "agent:A"},
            {"type": "join", "from": "agent:A", "to": "req:r1"}])   # r1 不是接力叶子
        self.assertEqual(got["reason"], "unknown_edge")

    def test_spawn_to_foreign_agent_degrades(self):
        """spawn 指到别的轮的子会话：对不上 parent_id 证据 → unknown_edge。"""
        turns = [{"turn_id": "T1", "start": 0, "end": 100, "leaves": [],
                  "agents": [{"id": "agent:A", "start": 0, "end": 50}]},
                 {"turn_id": "T2", "start": 200, "end": 300, "leaves": [], "agents": []}]
        got = zusage._perf_trace_path(turns, [{"type": "spawn", "from": "turn:T2",
                                               "to": "agent:A"}])
        self.assertEqual((got["status"], got["reason"]), ("degraded", "unknown_edge"))

    def test_slow_branch_follows_latest_finisher_across_turns(self):
        """慢分支＝完成最晚者（含子代理墙钟终点）所在轮，不写「阻塞」。"""
        turns = [{"turn_id": "T1", "start": 0, "end": 100, "leaves": [],
                  "agents": [{"id": "agent:A", "start": 0, "end": 50000}]},
                 {"turn_id": "T2", "start": 200, "end": 300,
                  "leaves": [{"id": "x", "start": 200, "end": 300}], "agents": []}]
        got = zusage._perf_trace_path(turns, [{"type": "spawn", "from": "turn:T1",
                                               "to": "agent:ghost"}])
        self.assertEqual((got["status"], got["reason"]), ("degraded", "dangling"))
        self.assertEqual(got["slow_branch_turn_id"], "T1",
                         "最晚完成的是 agent:A（50000），慢分支在 T1")

    def test_path_never_crosses_turns(self):
        """跨轮无证据边：最长路只在单轮内取，不把两轮串成假路径。"""
        turns = [{"turn_id": "T1", "start": 0, "end": 10000,
                  "leaves": [{"id": "a1", "start": 0, "end": 5000},
                             {"id": "a2", "start": 5000, "end": 10000}], "agents": []},
                 {"turn_id": "T2", "start": 20000, "end": 30000,
                  "leaves": [{"id": "b1", "start": 20000, "end": 21000}], "agents": []}]
        got = zusage._perf_trace_path(turns, [])
        self.assertEqual(got["nodes"], ["a1", "a2"])
        self.assertEqual(got["blocking_ms"], 10000)

    def test_empty_structure_is_proven_with_null_blocking(self):
        """空结构：无路径可证，blocking 写 null（「没有路径」不冒充「零阻塞」）。"""
        got = zusage._perf_trace_path([], [])
        self.assertEqual(got["status"], "proven")
        self.assertEqual((got["nodes"], got["edges"], got["blocking_ms"]), ([], [], None))


class SyntheticDbCase(unittest.TestCase):
    """自建小库（empty 变体 + 手插行，fx._insert 按表实际列取交集）+ 进程内库路径隔离
    （zusage.DB_PATH 模块量 + env 双钉，退出恢复——查询只落临时夹具库，绝不碰真实库）。"""

    def build_db(self, sessions, turns, requests):
        import os
        import sqlite3
        self.dir = Path(tempfile.mkdtemp(prefix="perf-trace-syn-"))
        self.db = fx.build(self.dir / "db", "empty")
        con = sqlite3.connect(str(self.db))
        try:
            fx._insert(con, "session", sessions)
            fx._insert(con, "turn_usage", turns)
            fx._insert(con, "model_usage", requests)
            con.commit()
        finally:
            con.close()
        self._saved_dbpath = zusage.DB_PATH
        zusage.DB_PATH = self.db
        os.environ["ZCODE_SESSION_DB_PATH"] = str(self.db)
        self.addCleanup(self._cleanup)

    def _cleanup(self):
        import os
        import shutil
        zusage.DB_PATH = self._saved_dbpath
        os.environ.pop("ZCODE_SESSION_DB_PATH", None)
        shutil.rmtree(str(self.dir), ignore_errors=True)

    def query_trace(self, sid):
        return self.query_trace_body({"scope": {"kind": "session", "session_id": sid}})

    def query_trace_body(self, body):
        return zusage._perf_query("trace", zusage.default_context("zcode"), body)


def _synth_session(sid, parent=None):
    """一条 session 行（列集与夹具 _sessions 同款，够 trace 的 join/归组用）。"""
    return {"id": sid, "project_id": "p", "parent_id": parent, "slug": sid.replace("_", "-"),
            "directory": "/d", "title": "t", "version": "v",
            "task_type": "subagent_child" if parent else "interactive",
            "time_created": fx.T0 - fx.HOUR, "time_updated": fx.T0, "last_outcome": "completed"}


class JoinProvenTurnTests(SyntheticDbCase):
    """F3（R1）join 正向承重钉：同轮子会话 [T+1000, T+6000] 跑完后，父轮下一请求
    j_pre 才于 T+8000 开始（严格晚于子会话最晚 end）——按冻结 §3-2「实际决定后续开始
    的前置」可证；_perf_trace_groups 与 _perf_trace_path 双推一致 → proven，edges 含
    推导出的 join 边（degraded 家族 ④-⑦ 的反向钉由 TracePathGoldenTests 承担）。"""

    def test_provable_join_is_proven_with_join_edge(self):
        T = fx.T0
        sessions = [_synth_session("sess_join_p"), _synth_session("sess_join_c", "sess_join_p")]
        turns = [fx._turn("sess_join_p", "turn_join", T, T + 60000, 2)]
        requests = [
            fx._req("j_early", "sess_join_p", "turn_join", T, T, T + 500, 100),
            fx._req("j_pre", "sess_join_p", "turn_join", T + 8000, T + 8100, T + 12000, 200),
            fx._req("c_0", "sess_join_c", "turn_sub", T + 1000, T + 1200, T + 6000, 400,
                    source="subagent"),
        ]
        self.build_db(sessions, turns, requests)
        env = self.query_trace("sess_join_p")
        path = env["data"]["path"]
        self.assertEqual(path["status"], "proven")
        self.assertIsNone(path["reason"])
        # join 落点是「派出后第一个开始的叶子」= j_pre 的 waiting 跨度（[8000,8100)）
        self.assertEqual(path["edges"], [
            {"type": "join", "from": "agent:sess_join_c", "to": "req:j_pre:waiting"},
            {"type": "spawn", "from": "turn:turn_join", "to": "agent:sess_join_c"}])
        # 关键路径 500+5000+100+3900=9500：join 保证的时间先后让子代理分支可接力
        self.assertEqual(path["nodes"], ["req:j_early:generation", "agent:sess_join_c",
                                         "req:j_pre:waiting", "req:j_pre:generation"])
        self.assertEqual(path["blocking_ms"], 9500)
        self.assertIsNone(path["slow_branch_turn_id"])


class AgentEnumCapTests(SyntheticDbCase):
    """O1（R1）：子会话枚举超帽（1001 个都有请求行的子会话）→ 截断可见——id 序最后
    的第 1001 个不在 spans，且 coverage.partial 为真；本库其余全干净（无坏行、无缺端
    点、轮表在而无行），partial 只能来自枚举溢出旗标（区分度）。"""

    def test_enumeration_overflow_marks_partial(self):
        T = fx.T0
        sessions = [_synth_session("sess_cap")]
        requests = []
        for i in range(1001):
            kid = "sess_zk_%04d" % i
            sessions.append(_synth_session(kid, "sess_cap"))
            requests.append(fx._req("zk_%04d" % i, kid, None, T + i * 1000,
                                    T + i * 1000 + 100, T + i * 1000 + 5000, 100,
                                    source="subagent"))
        self.build_db(sessions, [], requests)
        body = {"scope": {"kind": "session", "session_id": "sess_cap"}, "limit": 500}
        spans = []
        env = self.query_trace_body(dict(body))
        while True:
            spans.extend(env["data"]["spans"])
            if env["next_cursor"] is None:
                break
            env = self.query_trace_body(dict(body, cursor=env["next_cursor"]))
        agents = [s for s in spans if s["kind"] == "agent"]
        self.assertEqual(len(agents), 1000, "枚举超帽截到 1000（跨页收集后仍少一个）")
        self.assertNotIn("agent:sess_zk_1000", {s["id"] for s in agents})
        self.assertTrue(env["coverage"]["partial"], "partial 必须暴露枚举溢出，不静默假全量")
        self.assertEqual(env["data"]["path"]["status"], "proven")


class ParseIncludeKpiTests(unittest.TestCase):
    """include_kpi 进选项白名单（冻结 §7 不变量③）：trace 专有、布尔、缺省 true；
    其它操作照旧拒未知键。"""

    def test_trace_accepts_and_defaults_true(self):
        opts = zusage._perf_parse_query({"scope": {"kind": "session", "session_id": "sess_a"}},
                                        "trace")
        self.assertIs(opts["include_kpi"], True)
        opts = zusage._perf_parse_query({"include_kpi": False}, "trace")
        self.assertIs(opts["include_kpi"], False)
        opts = zusage._perf_parse_query({"include_kpi": None}, "trace")
        self.assertIs(opts["include_kpi"], True)   # 显式 null 宽容同 schema_version 先例

    def test_non_bool_rejected_on_trace(self):
        for bad in ("yes", 1, 0):
            with self.subTest(bad=bad):
                with self.assertRaises(zusage.PerfFailure) as caught:
                    zusage._perf_parse_query({"include_kpi": bad}, "trace")
                self.assertEqual(caught.exception.code, "INVALID_REQUEST")

    def test_other_ops_reject_include_kpi(self):
        """include_kpi 只在 trace 上提供（fail-closed，R1-次2 先例同款）。"""
        for op in ("requests", "history", "models"):
            with self.subTest(op=op):
                with self.assertRaises(zusage.PerfFailure) as caught:
                    zusage._perf_parse_query({"include_kpi": True}, op)
                self.assertEqual(caught.exception.code, "INVALID_REQUEST")


class FixtureCase(unittest.TestCase):
    """合成夹具（full 变体）+ 只读连接 + 进程内库路径隔离（zusage.DB_PATH 模块量 + env
    双钉，退出恢复）——查询必须落在夹具库上，绝不触碰真实用户库；搭法与
    tests/test_perf_ops.py 的 EnvCase 同款。"""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="perf-trace-algo-"))
        self.db = fx.build(self.dir / "full", "full")
        import sqlite3
        self.con = sqlite3.connect(zusage._ro_db_uri(self.db), uri=True)
        self.con.row_factory = sqlite3.Row
        self._saved_dbpath = zusage.DB_PATH
        zusage.DB_PATH = self.db
        import os
        os.environ["ZCODE_SESSION_DB_PATH"] = str(self.db)
        self.addCleanup(self.con.close)
        self.addCleanup(setattr, zusage, "DB_PATH", self._saved_dbpath)
        self.addCleanup(lambda: os.environ.pop("ZCODE_SESSION_DB_PATH", None))
        self.addCleanup(self._rm_dir)

    def _rm_dir(self):
        import shutil
        shutil.rmtree(str(self.dir), ignore_errors=True)


class OpTraceWiringTests(FixtureCase):
    """op 级接线：kpi/path 两键的形状、墙钟口径、分页同值、include_kpi 开关。"""

    def query(self, body):
        return zusage._perf_query("trace", zusage.default_context("zcode"), body)

    def test_turn_scope_kpi_matches_hand_computed_buckets(self):
        """turn_mixed：墙钟=轮容器 [0,15k]，六桶 5+4+3+3（T16 名条在真实查询层的落点）；
        path=proven（无子代理可归组），blocking=最重叶子 8000。"""
        env = self.query({"scope": {"kind": "turn", "session_id": fx.SID["a"],
                                    "turn_id": "turn_mixed"}})
        kpi = env["data"]["kpi"]
        self.assertEqual(kpi["wall_ms"], 15000)
        self.assertEqual(kpi["buckets"], {"gen_ms": 5000, "wait_ms": 0, "tool_ms": 4000,
                                          "other_ms": 0, "overlap_ms": 3000, "unknown_ms": 3000})
        self.assertEqual((kpi["working_ms"], kpi["active_ms"], kpi["peak"]), (15000, 12000, 2))
        self.assertEqual(kpi["coverage"], "complete")
        path = env["data"]["path"]
        self.assertEqual(path["status"], "proven")
        self.assertEqual(path["nodes"], ["req:m1:generation"])
        self.assertEqual(path["blocking_ms"], 8000)
        self.assertEqual(path["edges"], [])

    def test_turn_scope_parallel_kpi_and_spawn_edges(self):
        """turn_parallel：gen 独占 10000＋重叠 10000；两个子代理经 parent_id 链＋时间归组
        进 spawn 边（接力叶子不晚于子会话结束→无 join 边，仍 proven）。"""
        env = self.query({"scope": {"kind": "turn", "session_id": fx.SID["a"],
                                    "turn_id": "turn_parallel"}})
        kpi = env["data"]["kpi"]
        self.assertEqual(kpi["wall_ms"], 20000)
        self.assertEqual((kpi["buckets"]["gen_ms"], kpi["buckets"]["overlap_ms"]), (10000, 10000))
        self.assertEqual(sum(kpi["buckets"].values()), kpi["wall_ms"])
        self.assertEqual(kpi["coverage"], "complete")
        path = env["data"]["path"]
        self.assertEqual(path["status"], "proven")
        self.assertEqual(path["nodes"], ["req:p1:generation"])
        self.assertEqual(path["blocking_ms"], 15000)
        self.assertEqual(path["edges"], [
            {"type": "spawn", "from": "turn:turn_parallel", "to": "agent:" + fx.SID["c1"]},
            {"type": "spawn", "from": "turn:turn_parallel", "to": "agent:" + fx.SID["c2"]}])

    def test_session_scope_kpi_partial_never_fakes_full(self):
        """session scope：未完成工具（end:null）→ 排除 → kpi partial；空档不入桶
        （六桶和==active_ms < wall），不静默假全量。"""
        env = self.query({"scope": {"kind": "session", "session_id": fx.SID["a"]}})
        kpi = env["data"]["kpi"]
        self.assertEqual(kpi["coverage"], "partial")
        self.assertEqual(kpi["wall_ms"], 10805000)   # 叶子包络：w1 wait 起点 ~ live1 gen 终点（hour3）
        # w3 无首字回退 started 窗（2026-12-18）→ 新增 generation 叶 [start, ct)=10s：
        # working = 247000+10000；gen_ms = 31100+10000（原 [15k,31k) 空档无其他叶子，独占入桶）
        self.assertEqual(kpi["working_ms"], 257000)
        self.assertEqual(kpi["peak"], 2)
        self.assertEqual(kpi["buckets"],
                         {"gen_ms": 41100, "wait_ms": 2900, "tool_ms": 187000, "other_ms": 0,
                          "overlap_ms": 13000, "unknown_ms": 0})
        self.assertEqual(sum(kpi["buckets"].values()), kpi["active_ms"])
        self.assertLess(sum(kpi["buckets"].values()), kpi["wall_ms"])
        self.assertEqual(env["data"]["path"]["status"], "proven")

    def test_include_kpi_false_omits_both_keys(self):
        env = self.query({"scope": {"kind": "turn", "session_id": fx.SID["a"],
                                    "turn_id": "turn_mixed"}, "include_kpi": False})
        self.assertNotIn("kpi", env["data"])
        self.assertNotIn("path", env["data"])

    def test_kpi_identical_on_every_page(self):
        """KPI 不分页：每页对窗口全量叶子重算，值逐页相同（与游标 win 无关）。"""
        body = {"scope": {"kind": "session", "session_id": fx.SID["a"]}, "limit": 5}
        first = self.query(dict(body))
        second = self.query(dict(body, cursor=first["next_cursor"]))
        self.assertIsNotNone(first["next_cursor"])
        self.assertEqual(first["data"]["kpi"], second["data"]["kpi"])
        self.assertEqual(first["data"]["path"], second["data"]["path"])

    def test_scan_cap_escalates_to_kpi_partial(self):
        """T17：叶子超扫描帽（20001 条规模库）→ kpi.coverage=partial＋coverage.truncated，
        不静默假全量（P2 遗留的 scan_truncated 在此显式化）。"""
        db = fx.build(self.dir / "scale", "scale:%d" % (zusage._PERF_TRACE_SCAN_MAX + 1))
        zusage.DB_PATH = db
        import os
        os.environ["ZCODE_SESSION_DB_PATH"] = str(db)
        env = self.query({"scope": {"kind": "session", "session_id": fx.SID["scale"]},
                          "limit": 1000})
        kpi = env["data"]["kpi"]
        self.assertEqual(kpi["coverage"], "partial")
        self.assertTrue(env["coverage"]["truncated"])
        self.assertEqual(kpi["buckets"]["gen_ms"], 20000 * 10000)   # 只算扫到的 20000 叶（生成窗口 ct−ft=10s）
        self.assertEqual(kpi["buckets"]["unknown_ms"], 0)   # partial：空档不入桶


if __name__ == "__main__":
    unittest.main()
