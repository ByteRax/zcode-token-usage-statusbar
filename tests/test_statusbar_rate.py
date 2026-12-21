# -*- coding: utf-8 -*-
"""状态条「生成速度」（zusage._session_snapshot 的 last.tps）与逐问速率行同一计时口径。

运行：python3 -B -m unittest discover -s tests -p 'test_*.py'
"""
import contextlib
import importlib.util
import io
import json
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
PLUGIN = REPO / "plugins" / "zcode-token-usage-statusbar"
if str(PLUGIN) not in sys.path:
    sys.path.append(str(PLUGIN))   # token_rate 依赖同目录的 runtime_lock


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = load("statusbar_rate_zusage", REPO / "zusage.py")
token_rate = load("statusbar_rate_token_rate", PLUGIN / "token_rate.py")

# 只建 _session_snapshot 实际读取的表与列
SCHEMA = """
create table session (id text primary key, title text, parent_id text, time_created integer,
  summary_additions integer, summary_deletions integer, summary_files integer,
  project_id text, directory text);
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


class StatusbarRateTests(unittest.TestCase):
    def tps(self, model, reasoning=0, first_token=True):
        """与真库显示 753.2 t/s 的那次请求同款数据：输出 1074，首字 13661ms，总耗时 15087ms。"""
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        start = 1_000_000
        con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    ("r1", "s", "turn", "main_turn", "", "account:test", model, "completed", start,
                     start + 13661 if first_token else None, start + 15087, 15087,
                     13661 if first_token else None, 10, 1074, reasoning, 0, 0, 1084, 0, 0, 0))
        return zusage._session_snapshot(con, "s", {"context_window": 200000})["last"]["tps"]

    def test_claude_unreported_thinking_counts_from_request_start(self):
        # 回归：按首字窗口曾显示 1074 ÷ 1.426s = 753.2 t/s。
        self.assertEqual(self.tps("claude-opus-5-5"), 71.2)

    def test_window_rule_for_other_models_is_unchanged(self):
        self.assertEqual(self.tps("GLM-5.3"), 753.2)                    # 无思考：首字窗口
        self.assertEqual(self.tps("gpt-6.1-sol", reasoning=224), 71.2)  # 上报思考：整段
        # 缺首字：2026-12-18 起回退 started_at 窗口（1074 ÷ 15.087s = 71.2，等待期计入
        # 分母、速度偏低但不再空窗——真库 GLM-5.3-FlashX 主轮 38% 缺首字，空窗过频；
        # 2026-10-16～12-17 曾直接返回 0：缺首字且无更早的有效请求可回退即不可信）
        self.assertEqual(self.tps("GLM-5.3", first_token=False), 71.2)

    def test_rule_matches_rate_line(self):
        models = ["claude-opus-5-5", "anthropic/claude-3.7-sonnet", "Claude-Sonnet-4",
                  "GLM-5.3", "gpt-6.1-sol", "", None]
        expected = [True, True, True, False, False, False, False]
        self.assertEqual([zusage.hides_reasoning(m) for m in models], expected)
        self.assertEqual([token_rate.hides_reasoning(m) for m in models], expected)

    def _insert_row(self, con, rid, model, started_at, completed_at, output_tokens,
                     first_token_at=None, reasoning=0, turn_id="turn"):
        con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (rid, "s", turn_id, "main_turn", "", "account:test", model, "completed", started_at,
                     first_token_at, completed_at,
                     completed_at - started_at if started_at is not None else None,
                     (completed_at - first_token_at) if first_token_at else None,
                     10, output_tokens, reasoning, 0, 0, output_tokens + 10, 0, 0, 0))

    def test_missing_first_token_tail_now_rates_from_started_window(self):
        """缺首字的尾巴请求自 2026-12-18 起以 started_at 窗口自评（等待期计入分母：
        11 ÷ 6.173s ≈ 1.8 t/s，速度偏低但不再空窗；2026-10-16～12-17 曾判不可信、
        回退上一条有效请求 102.2）。向前找仍保留给「连 started_at 都没有」的无窗行
        （见 test_missing_first_token_with_no_valid_fallback_is_zero）。"""
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        base = 1_000_000
        # 有效请求：441 token，首字后 4316ms 产出 → 102.2 t/s（真库原始数字）
        self._insert_row(con, "r1", "GLM-5.3", base, base + 10000, 441,
                          first_token_at=base + 10000 - 4316)
        # 缺首字的小尾巴请求：11 token，总耗时 6173ms（2026-10-16 真库案例的原始行）
        self._insert_row(con, "r2", "GLM-5.3", base + 10000, base + 10000 + 6173, 11,
                          first_token_at=None)
        snap = zusage._session_snapshot(con, "s", {"context_window": 200000})
        self.assertEqual(snap["last"]["tps"], 1.8)   # 尾巴行自评，不再回退 r1 的 102.2
        turn = snap["last_turn"]
        self.assertEqual(turn["tps"], 43.1)          # Σ452 ÷ Σ(4316+6173)ms
        self.assertEqual(turn["rated_output"], 452)
        self.assertEqual(turn["unrated_output"], 0)
        self.assertEqual(turn["gen_ms"], 10489)

    def test_missing_first_token_with_no_valid_fallback_is_zero(self):
        """无窗行（缺首字且缺 started_at）不可评：全部无窗返回 0（chip 按既有约定隐藏，
        不新增文案）；最后一行无窗时向前找最近有效请求的 scan-back 仍保留。缺首字但有
        started_at 的行自 2026-12-18 起自评，不属无窗集合。"""
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        base = 1_000_000
        self._insert_row(con, "w1", "GLM-5.3", None, base + 6173, 11, first_token_at=None)
        tps = zusage._session_snapshot(con, "s", {"context_window": 200000})["last"]["tps"]
        self.assertEqual(tps, 0)
        # 最后一行无窗、前面有有效行：scan-back 到 r1 的 102.2
        self._insert_row(con, "r1", "GLM-5.3", base, base + 10000, 441,
                          first_token_at=base + 10000 - 4316)
        self._insert_row(con, "w2", "GLM-5.3", None, base + 16173, 11, first_token_at=None)
        tps = zusage._session_snapshot(con, "s", {"context_window": 200000})["last"]["tps"]
        self.assertEqual(tps, 102.2)

    def test_tooltip_rate_and_span_follow_valid_sample(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title, time_created) values ('s', 't', 900000)")
        self._insert_row(con, "r1", "GLM-5.3", 1000000, 1010000, 441,
                         first_token_at=1005684)
        self._insert_row(con, "r2", "GLM-5.3", 1010000, 1016173, 11)   # 缺首字尾巴：自评 1.8
        for completed_turn in (False, True):
            with self.subTest(completed_turn=completed_turn):
                if completed_turn:
                    con.execute("insert into turn_usage (session_id,turn_id,status,output_tokens,duration_ms) "
                                "values ('s','turn','completed',452,99000)")
                snap = zusage._session_snapshot(con, "s", {"context_window": 200000})
                self.assertEqual(snap["last"]["tps"], 1.8)   # 最近样本＝r2 自身（started_at 窗口）
                self.assertEqual((snap["last"]["startedAt"], snap["last"]["endedAt"]),
                                 (1010000, 1016173))
                self.assertEqual(snap["last"]["duration_ms"], 6173)
                turn = snap["last_turn"]
                self.assertEqual(turn["tps"], 43.1)          # Σ452 ÷ Σ(4316+6173)ms
                self.assertEqual(turn["rated_output"], 452)
                self.assertEqual(turn["unrated_output"], 0)
                self.assertEqual(turn["gen_ms"], 10489)
                self.assertEqual((turn["started"], turn["ended"]), (1000000, 1016173))
                self.assertEqual(turn["duration_ms"], 99000 if completed_turn else 16173)

    def test_turn_rate_is_weighted_and_excludes_invalid_windows(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id,title) values ('s','t')")
        self._insert_row(con, "r1", "GLM-5.3", 1000, 5000, 100, first_token_at=3000)
        self._insert_row(con, "r2", "claude-sonnet", 10000, 14000, 300, first_token_at=13000)
        self._insert_row(con, "r3", "GLM-5.3", 15000, 15100, 50, first_token_at=15001)
        self._insert_row(con, "r4", "GLM-5.3", 16000, 3616000, 70, first_token_at=16000)
        turn = zusage._session_snapshot(con, "s", {"context_window": 200000})["last_turn"]
        self.assertEqual(turn["tps"], 66.7)
        self.assertEqual(turn["gen_ms"], 6000)
        self.assertEqual(turn["rated_output"], 400)
        self.assertEqual(turn["unrated_output"], 120)

    def test_model_detail_avg_tps_uses_weighted_window_per_model(self):
        """v375 模型明细平均速度：逐模型 Σ有效输出÷Σ有效窗口，与会话 KPI 同口径；
        无效段（缺首字/窗口超界）不进分子分母；仅含无效段的模型显 0（渲染端 —）。"""
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id,title) values ('s','t')")
        # GLM-5.3 两段：r1 有效（1000 t/s，gen 4000ms），r2 无效（缺首字且缺 started_at，无窗）
        self._insert_row(con, "r1", "GLM-5.3", 1000, 5000, 4000, first_token_at=1000)
        self._insert_row(con, "r2", "GLM-5.3", None, 10500, 999, first_token_at=None)
        # claude 一段：有效，gen 用 started_at（覆盖 thinking 窗口前移）
        self._insert_row(con, "r3", "claude-opus", 20000, 24000, 800, first_token_at=23500)
        snap = zusage._session_snapshot(con, "s", {"context_window": 200000})
        by_model = {m["model"].lower(): m["avg_tps"] for m in snap["models"]}
        # GLM: 4000 ÷ 4s = 1000；claude: 800 ÷ 4s = 200
        self.assertEqual(by_model["glm-5.3"], 1000.0)
        self.assertEqual(by_model["claude-opus"], 200.0)
        # 会话 KPI 仍在（总有效 = 4800 ÷ 8s）
        self.assertEqual(snap["avg_tps"], 600.0)

    def test_model_detail_avg_tps_zero_when_no_valid_window(self):
        """仅含无效段（无窗：缺首字且缺 started_at）的模型 avg_tps=0（消费端显 —，不显假速度）。"""
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id,title) values ('s','t')")
        self._insert_row(con, "r1", "GLM-5.3", None, 10500, 999, first_token_at=None)
        snap = zusage._session_snapshot(con, "s", {"context_window": 200000})
        self.assertEqual(snap["models"][0]["avg_tps"], 0)
        self.assertEqual(snap["avg_tps"], 0)

    def test_turn_rate_per_model_accumulates_in_pending_dict(self):
        """_turn_rate 的可选 per_model 在同遍循环累加，返回结构不变。"""
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into model_usage (id,session_id,model_id,status,output_tokens,first_token_at,started_at,completed_at)"
                    " values ('a','s','Model-A','completed',500,1000,1000,1500)")
        con.execute("insert into model_usage (id,session_id,model_id,status,output_tokens,first_token_at,started_at,completed_at)"
                    " values ('b','s','model-a','completed',300,2000,2000,2250)")
        rows = con.execute(
            "select output_tokens, first_token_at, completed_at, started_at, reasoning_tokens, model_id, provider_id"
            " from model_usage").fetchall()
        per_model = {}
        result = zusage._turn_rate(rows, frozenset(), per_model)
        self.assertEqual(per_model, {"model-a": [800, 750]})
        self.assertEqual(result["rated_output"], 800)
        self.assertEqual(result["gen_ms"], 750)

    def test_unrated_request_does_not_publish_speed_sample_span(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id,title) values ('s','t')")
        self._insert_row(con, "r1", "GLM-5.3", None, 5000, 100)   # 无窗行（缺首字且缺 started_at）
        snap = zusage._session_snapshot(con, "s", {"context_window": 200000})
        self.assertEqual(snap["last_turn"]["tps"], 0)
        self.assertEqual(snap["last_turn"]["unrated_output"], 100)
        self.assertEqual((snap["last"]["startedAt"], snap["last"]["endedAt"]), (0, 0))

    def test_today_cache_keeps_totals_and_span_together_across_midnight(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        day = zusage._day_start()
        start = zusage._epoch_ms(day)
        proxy = mock.Mock(wraps=con)
        proxy.close = mock.Mock()
        with mock.patch.object(zusage, "connect", return_value=proxy), \
             mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
             mock.patch.object(zusage, "_AGG_CACHE", {}), \
             mock.patch.object(zusage, "_day_start", return_value=day) as day_start, \
             mock.patch.object(zusage, "_scan_session_ids", return_value=[]), \
             mock.patch.object(zusage, "_remote_setup", return_value=None):
            empty = zusage.snapshot()["today"]
            self.assertEqual((empty["requests"], empty["started"], empty["last_at"]), (0, 0, 0))
            self._insert_row(con, "r1", "GLM-5.3", start + 1000, start + 5000, 100)
            cached = zusage.snapshot()["today"]
            self.assertEqual(cached, empty)
            zusage._AGG_CACHE.clear()
            updated = zusage.snapshot()["today"]
            self.assertEqual((updated["requests"], updated["started"], updated["last_at"]),
                             (1, start + 1000, start + 5000))
            day_start.return_value = day + zusage.timedelta(days=1)
            tomorrow = zusage.snapshot()["today"]
            self.assertEqual((tomorrow["requests"], tomorrow["started"], tomorrow["last_at"]), (0, 0, 0))

    def test_session_span_excludes_failed_requests_in_full_and_light_snapshots(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id,title,time_created) values ('s','t',500)")
        self._insert_row(con, "r1", "GLM-5.3", 1000, 5000, 100, first_token_at=2000)
        self._insert_row(con, "error", "GLM-5.3", 6000, 9000, 100)
        con.execute("update model_usage set status='error' where id='error'")
        for fn in (zusage._session_snapshot, zusage._light_snapshot):
            with self.subTest(snapshot=fn.__name__):
                snap = fn(con, "s", {"context_window": 200000})
                self.assertEqual((snap["started"], snap["last_at"]), (1000, 5000))
                self.assertEqual(snap["requests"], 1)

    def test_only_failed_session_falls_back_to_created_time(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id,title,time_created) values ('s','t',500)")
        self._insert_row(con, "error", "GLM-5.3", 6000, 9000, 100)
        con.execute("update model_usage set status='error' where id='error'")
        for fn in (zusage._session_snapshot, zusage._light_snapshot):
            with self.subTest(snapshot=fn.__name__):
                snap = fn(con, "s", {"context_window": 200000})
                self.assertEqual(snap["started"], 500)
                self.assertEqual(snap["last_at"], 0)

    def test_older_error_does_not_move_latest_completion_backwards(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id,title,time_created) values ('s','t',500)")
        self._insert_row(con, "r1", "GLM-5.3", 1000, 5000, 100, first_token_at=2000)
        self._insert_row(con, "error", "GLM-5.3", 2000, 3000, 100)
        con.execute("update model_usage set status='error' where id='error'")
        for fn in (zusage._session_snapshot, zusage._light_snapshot):
            with self.subTest(snapshot=fn.__name__):
                self.assertEqual(fn(con, "s", {"context_window": 200000})["last_at"], 5000)

    def test_snapshot_force_sid_deep_in_pool_gets_full_snapshot(self):
        """上游 issue #22（xhwxt PR #24/#27 同源）：force 会话若本来就排在最近池里（插入被
        跳过、原位保留在池内第 len(force)+3 位之后），按池内位置分层会把它误降级成轻量行
        ——last_turn/last/tools.list 全空，条面只剩总 token。分层必须按 sid 判定：force 会话
        恒为完整快照；池内长尾非 force 行维持轻量瘦身不变。"""
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        # 按最近活跃排序的 6 个常规会话；force 会话 force_deep 位居第 5（i=4 >= full_n=4）
        sids = ["latest", "n1", "n2", "n3", "force_deep", "tail"]
        for i, sid in enumerate(sids):
            con.execute("insert into session (id,title,time_created) values (?,?,?)", (sid, "t", 100 + i))
        for sid, rid, model in (("force_deep", "rf", "GLM-5.3"), ("n3", "r3", "GLM-4.7"), ("tail", "rt", "GLM-4.6")):
            con.execute(
                "insert into model_usage (id, session_id, agent, provider_id, model_id, query_source,"
                " status, started_at, completed_at, output_tokens) values (?,?,?,?,?,?,?,?,?,?)",
                (rid, sid, "", "account:test", model, "main_turn", "completed", 1000, 5000, 64))
        con.execute("insert into tool_usage values ('force_deep','Read','completed',12)")
        rows = [(sid, 1000 - i * 10) for i, sid in enumerate(sids)]
        with mock.patch.object(zusage, "connect", return_value=con), \
             mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
             mock.patch.object(zusage, "_cached_agg", side_effect=lambda key, fn: fn()), \
             mock.patch.object(zusage, "_scan_session_ids", return_value=rows), \
             mock.patch.object(zusage, "_remote_setup", return_value=None):
            rec = zusage.snapshot(force_sid="force_deep")["recent"]
        by_sid = {row["sid"]: row for row in rec}
        self.assertEqual(by_sid["force_deep"]["last"]["model"], "GLM-5.3")   # force 恒完整（轻量行恒空串）
        self.assertTrue(by_sid["force_deep"]["tools"]["list"])               # 完整快照含工具明细（轻量行恒 []）
        self.assertEqual(by_sid["n3"]["last"]["model"], "GLM-4.7")           # 池首预算内（i=3 < full_n）仍完整
        self.assertEqual(by_sid["tail"]["last"]["model"], "")                # 长尾非 force 维持轻量瘦身

    def test_today_span_uses_start_of_requests_completed_today(self):
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        day = zusage._epoch_ms(zusage._day_start())
        self._insert_row(con, "old", "GLM-5.3", day - 10000, day - 1000, 100)
        self._insert_row(con, "cross", "GLM-5.3", day - 5000, day + 1000, 100)
        self._insert_row(con, "failed", "GLM-5.3", day - 20000, day + 2000, 100)
        con.execute("update model_usage set status='error' where id='failed'")
        with mock.patch.object(zusage, "connect", return_value=con), \
             mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
             mock.patch.object(zusage, "_cached_agg", side_effect=lambda key, fn: fn()), \
             mock.patch.object(zusage, "_scan_session_ids", return_value=[]), \
             mock.patch.object(zusage, "_remote_setup", return_value=None):
            today = zusage.snapshot()["today"]
        self.assertEqual(today["requests"], 1)
        self.assertEqual((today["started"], today["last_at"]), (day - 5000, day + 1000))



    def test_snapshot_top_level_provider_fallback_prefers_latest_account_request(self):
        """v96 额度 chip 的会话无历史回退：顶层 provider_fallback = 全局最近完成的
        account:* 请求；最近请求全是自定义 provider 时为空串（不回退）。"""
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        rows = [
            ("r1", "account:bigmodel-individual-coding-plan", "main_turn", 2000),
            ("r2", "new-provider-4", "main_turn", 3000),
            ("r3", "account:zai-pro-coding-plan", "subagent", 4000),   # 子代理不算
            ("r4", "account:bigmodel-team-coding-plan", "main_turn", 1500),  # 早于 r1
        ]
        for rid, prov, src, at in rows:
            con.execute(
                "insert into model_usage (id, agent, provider_id, model_id, query_source, status,"
                " started_at, completed_at, output_tokens) values (?,?,?,?,?,?,?,?,?)",
                (rid, "", prov, "m", src, "completed", at, at, 10))
        snap = zusage._session_snapshot(con, "s", {"context_window": 200000})
        self.assertEqual(snap["sid"], "s")
        def fresh_conn(with_account=True):
            c2 = sqlite3.connect(":memory:")
            c2.row_factory = sqlite3.Row
            c2.executescript(SCHEMA)
            c2.execute("insert into session (id, title) values ('s', 't')")
            rows = [("r2", "new-provider-4", 3000)] + ([("r1", "account:bigmodel-individual-coding-plan", 2000)] if with_account else [])
            for rid, prov, at in rows:
                c2.execute(
                    "insert into model_usage (id, agent, provider_id, model_id, query_source, status,"
                    " started_at, completed_at, output_tokens) values (?,?,?,?,?,?,?,?,?)",
                    (rid, "", prov, "m", "main_turn", "completed", at, at, 10))
            return c2
        with mock.patch.object(zusage, "connect", side_effect=lambda: fresh_conn(True)), \
             mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
             mock.patch.object(zusage, "_cached_agg", side_effect=lambda key, fn: fn()), \
             mock.patch.object(zusage, "_scan_session_ids", return_value=[]), \
             mock.patch.object(zusage, "_remote_setup", return_value=None):
            self.assertEqual(zusage.snapshot(force_sid="s")["provider_fallback"], "account:bigmodel-individual-coding-plan")
        with mock.patch.object(zusage, "connect", side_effect=lambda: fresh_conn(False)), \
             mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
             mock.patch.object(zusage, "_cached_agg", side_effect=lambda key, fn: fn()), \
             mock.patch.object(zusage, "_scan_session_ids", return_value=[]), \
             mock.patch.object(zusage, "_remote_setup", return_value=None):
            self.assertEqual(zusage.snapshot(force_sid="s")["provider_fallback"], "")

    def test_scnet_estimate_snapshot_and_local_rates(self):
        """阶段 3 SCNet：外部快照优先（契约校验），缺失时按抵扣表×modelPatterns 估算。"""
        import json
        import tempfile
        import time
        from pathlib import Path
        with tempfile.TemporaryDirectory() as tmp:
            secrets = Path(tmp) / "quota-secrets.json"
            secrets.write_text(json.dumps({"sources": {"scnet": {
                "enabled": True, "planCredits": 240000,
                "modelPatterns": {"GLM-*": "GLM-5.2", "DeepSeek-V*": "DeepSeek-V4-Flash"},
            }}}, ensure_ascii=False), encoding="utf-8")
            snap = Path(tmp) / "scnet_official.json"
            con = sqlite3.connect(":memory:")
            self.addCleanup(con.close)
            con.row_factory = sqlite3.Row
            con.executescript(SCHEMA)
            con.execute("insert into session (id, title) values ('s', 't')")
            t0 = int(time.time() * 1000)
            # GLM-5.2：(input+cacheWrite)=1_000_000 × 7543 + cacheRead=0 + output=1_000_000 × 26400 → 33943
            con.execute(
                "insert into model_usage (id, agent, provider_id, model_id, query_source, status,"
                " started_at, completed_at, input_tokens, cache_read_input_tokens,"
                " cache_creation_input_tokens, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?)",
                ("r1", "", "new-provider", "GLM-5.2-x", "main_turn", "completed", t0, t0,
                 900_000, 0, 100_000, 1_000_000))
            # DeepSeek-V4-Flash：input 1e6×1200 + output 1e6×2400 → 3600
            con.execute(
                "insert into model_usage (id, agent, provider_id, model_id, query_source, status,"
                " started_at, completed_at, input_tokens, cache_read_input_tokens,"
                " cache_creation_input_tokens, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?)",
                ("r2", "", "new-provider", "DeepSeek-V4-Flash", "main_turn", "completed", t0, t0,
                 1_000_000, 0, 0, 1_000_000))
            # 不匹配 pattern 的模型不计入
            con.execute(
                "insert into model_usage (id, agent, provider_id, model_id, query_source, status,"
                " started_at, completed_at, input_tokens, output_tokens) values (?,?,?,?,?,?,?,?,?,?)",
                ("r3", "", "new-provider", "Kimi-K3", "main_turn", "completed", t0, t0, 1_000_000, 1_000_000))

            with mock.patch.object(zusage, "__file__", str(Path(tmp) / "zusage.py")):
                # __file__ 在 mock 后指向临时目录；_scnet_* 用 Path(__file__).parent
                est = zusage._scnet_estimate(con)
                self.assertEqual(est["source"], "estimate")
                self.assertAlmostEqual(est["credits_used"], 33943 + 3600, places=1)
                self.assertEqual(est["plan_credits"], 240000)

                # 外部快照（有效）：覆盖估算
                snap.write_text(json.dumps({"used": 12345, "total": 240000, "fetchedAt": t0 - 1000}), encoding="utf-8")
                est2 = zusage._scnet_estimate(con)
                self.assertEqual(est2["source"], "snapshot")
                self.assertEqual(est2["credits_used"], 12345)

                # 快照过期（>24h）：弃用回落估算
                snap.write_text(json.dumps({"used": 1, "total": 240000, "fetchedAt": t0 - 25 * 3600 * 1000}), encoding="utf-8")
                est3 = zusage._scnet_estimate(con)
                self.assertEqual(est3["source"], "estimate")

                # 未启用 → None
                secrets.write_text(json.dumps({"sources": {"scnet": {"enabled": False, "planCredits": 1}}}), encoding="utf-8")
                self.assertIsNone(zusage._scnet_estimate(con))

    @staticmethod
    def _next_month(year, month):
        return (year + 1, 1) if month == 12 else (year, month + 1)

    def test_scnet_period_month_end_anchor_safety(self):
        """月末锚日：29/30/31 在短月按当月最后一天收敛，不抛 ValueError、不早移周期起点。"""
        from datetime import datetime
        with mock.patch.object(zusage, "__file__", "/tmp/zusage.py"):
            s_ms, e_ms = zusage._scnet_period({"planStart": "2026-01-31"})
            start, end = datetime.fromtimestamp(s_ms / 1000), datetime.fromtimestamp(e_ms / 1000)
            self.assertIn(start.day, (28, 29, 30, 31))
            self.assertEqual((end.year, end.month), self._next_month(start.year, start.month))
            self.assertLess(start, end)
            for anchor in ("2026-01-29", "2026-01-30", "2024-02-29"):
                s2, e2 = zusage._scnet_period({"planStart": anchor})
                self.assertLess(s2, e2)
            s3, e3 = zusage._scnet_period({})
            self.assertEqual(datetime.fromtimestamp(s3 / 1000).day, 1)
            self.assertEqual(datetime.fromtimestamp(e3 / 1000).day, 1)

    def _sub_fixture(self):
        """主会话 s + 两个子代理会话（v97 子代理速率夹具）：a1 三段（两有效一无窗）、
        b2 一段有效。生成窗口均为 completed_at − first_token_at（reasoning=0）。"""
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA + """
create table part (session_id text, data text, time_created integer, time_updated integer);
""")
        con.execute("insert into session (id, title) values ('s', 't')")
        con.execute("insert into session (id, title, parent_id) values ('sess_subagent_a1', 'a1', 's')")
        con.execute("insert into session (id, title, parent_id) values ('sess_subagent_b2', 'b2', 's')")
        base = 1_000_000

        def sub_row(rid, sid, started, completed, output, first_token):
            con.execute(
                "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (rid, sid, "turn1", "subagent", "sub-a", "account:test", "GLM-5.3", "completed",
                 started, first_token, completed,
                 completed - started if started is not None else None,
                 (completed - first_token) if first_token else None, 10, output, 0, 0, 0,
                 output + 10, 0, 0, 0))
        # a1: 2000tok/20s=100 + 1000tok/20s=50 → 加权 75.0；无窗段(11tok，缺首字且缺 started_at)不进分母
        sub_row("sa1", "sess_subagent_a1", base, base + 30000, 2000, base + 10000)
        sub_row("sa2", "sess_subagent_a1", base + 30000, base + 50000, 1000, base + 30000)
        sub_row("sa3", "sess_subagent_a1", None, base + 56173, 11, None)
        # b2: 500tok/10s = 50.0，且最后完成 → list 首位
        sub_row("sb1", "sess_subagent_b2", base + 60000, base + 70000, 500, base + 60000)
        return con

    def test_subagent_completed_segment_rate_fields(self):
        """sub.rate_avg / list[].tps_avg = 已完成段加权平均（Σ有效 output ÷ Σ有效窗口，
        口径与 last.tps/_turn_rate 一致）；无窗段只排除、不污染；主会话 last 不受子代理行影响。"""
        con = self._sub_fixture()
        self.addCleanup(con.close)
        snap = zusage._session_snapshot(con, "s", {"context_window": 200000})
        sub = snap["sub"]
        # 合计 (2000+1000+500) / (20+20+10)s = 3500/50 = 70.0
        self.assertEqual(sub["rate_avg"], 70.0)
        self.assertEqual(len(sub["list"]), 2)
        by_sid = {e["sid"]: e for e in sub["list"]}
        self.assertEqual(by_sid["sess_subagent_a1"]["tps_avg"], 75.0)
        self.assertEqual(by_sid["sess_subagent_b2"]["tps_avg"], 50.0)
        self.assertEqual(sub["list"][0]["sid"], "sess_subagent_b2")   # 按最后完成时间降序
        # started = 该子代理首个已完成请求 started_at（口径同四格时间范围行「起」）
        self.assertEqual(by_sid["sess_subagent_a1"]["started"], 1_000_000)
        self.assertEqual(by_sid["sess_subagent_b2"]["started"], 1_060_000)
        self.assertEqual(by_sid["sess_subagent_a1"]["last"], 1_056_173)
        # 主会话自身速率不掺入子代理行（session_id 隔离）
        self.assertEqual(snap["last"]["tps"], 0)

    def test_subagent_rate_zero_without_subagents(self):
        """无子代理 / 轻量快照占位：rate_avg 恒为 0（结构完整，overlay 按字段渲染）。"""
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        self._insert_row(con, "r1", "GLM-5.3", 1_000_000, 1_010_000, 441,
                          first_token_at=1_000_000 + 10_000 - 4316)
        snap = zusage._session_snapshot(con, "s", {"context_window": 200000})
        self.assertEqual(snap["sub"]["rate_avg"], 0)
        self.assertEqual(snap["sub"]["list"], [])
        light = zusage._light_snapshot(con, "s", {"context_window": 200000})
        self.assertEqual(light["sub"]["rate_avg"], 0)
        self.assertEqual(light["sub"]["list"], [])


class ProviderFirstTokenWindowTests(unittest.TestCase):
    """首块落章 provider 判定（fork z1908144712 判据收编）：_provider_first_token_covers
    按 provider 的 ttft×reasoning 最小二乘斜率分区，含思考段的窗口随之选择——落章 provider
    用首字窗口（不把首块前的输入预处理摊进生成耗时），推理前置/样本不足走 started_at 默认。
    夹具互相独立，_COVERS_CACHE 必须在 setUp 重置（60s TTL 会跨测试串库）。"""

    def setUp(self):
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        self.con = sqlite3.connect(":memory:")
        self.addCleanup(self.con.close)
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SCHEMA)
        self.cfg = {"context_window": 200000}

    def seed(self, sid, provider, reasoning, ttft, start=1_000_000):
        """started→首字 3s（预处理），首字→完成 5s（生成）；st 窗口 8s / ft 窗口 5s。"""
        self.con.execute("insert or ignore into session (id, title) values (?, 't')", (sid,))
        self.con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                         (f"{sid}-{reasoning}", sid, "turn", "main_turn", "", provider,
                          "model-x", "completed", start, start + 3000, start + 8000,
                          7000, ttft, 100, 500, reasoning, 0, 0, 600, 0, 0, 0))

    def test_detection_and_gen_window_by_provider(self):
        for i in range(6):
            self.seed("sa", "prov-covers", 100 + 50 * i, 2500)          # 斜率 0：首块落章
            self.seed("sb", "prov-before", 100 + 50 * i, 5 * (100 + 50 * i))   # 斜率 5：推理前置
        for i in range(3):
            self.seed("sc", "prov-few", 100 + 50 * i, 2500)             # 样本不足：不判
        covers = zusage._provider_first_token_covers(self.con)
        self.assertEqual(covers, frozenset({"prov-covers"}))
        def last_row(sid):
            return self.con.execute(
                "select * from model_usage where session_id=? order by reasoning_tokens desc limit 1",
                (sid,)).fetchone()
        self.assertEqual(zusage._row_gen_ms(last_row("sa"), covers), 5000)   # 落章：首字窗口
        self.assertEqual(zusage._row_gen_ms(last_row("sb"), covers), 8000)   # 前置：started_at 窗口
        self.assertEqual(zusage._row_gen_ms(last_row("sc"), covers), 8000)   # 不判：默认 started_at

    def test_session_snapshot_last_tps_follows_cover_set(self):
        for i in range(6):
            self.seed("sa", "prov-covers", 100 + 50 * i, 2500)
        snap = zusage._session_snapshot(self.con, "sa", self.cfg)
        self.assertEqual(snap["last"]["provider_id"], "prov-covers")
        self.assertEqual(snap["last"]["tps"], 100.0)   # 500 tok ÷ 5.0s 首字窗口（旧口径为 62.5）

    def test_cache_reset_is_required_across_databases(self):
        # 换库后旧集合不得外溢：重置缓存是新库拿到正确判定的前提（测试与换库场景同款纪律）
        for i in range(6):
            self.seed("sa", "prov-covers", 100 + 50 * i, 2500)
        self.assertEqual(zusage._provider_first_token_covers(self.con), frozenset({"prov-covers"}))
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        self.assertEqual(zusage._provider_first_token_covers(None), frozenset())


class SessionAvgTpsTests(unittest.TestCase):
    """v181（PR #157）：快照新增 avg_tps——全会话已完成 main_turn 段加权平均
    （Σ有效输出 ÷ Σ生成窗口，_row_gen_ms 同款窗口口径；辅助源与子代理行不计；
    无有效样本返回 0，消费端据此回退原行为）。夹具互相独立，_COVERS_CACHE 在 setUp
    重置（60s TTL 会跨测试串库，纪律同 ProviderFirstTokenWindowTests）。"""

    def setUp(self):
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())

    def snap_avg(self, rows, sid="s"):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values (?, 't')", (sid,))
        for r in rows:
            con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", r)
        return zusage._session_snapshot(con, sid, {"context_window": 200000})["avg_tps"]

    def row(self, rid, start, ft, completed, output, reasoning=0, source="main_turn",
            status="completed", model="GLM-5.3"):
        return (rid, "s", "t", source, "", "account:test", model, status, start, ft,
                completed, completed - start if start is not None else None,
                ft - start if (ft and start is not None) else None,
                10, output, reasoning, 0, 0, output + 10, 0, 0, 0)

    def test_weighted_mean_over_whole_session(self):
        # r1 无思考：窗口 = completed − ft = 5000ms，1000 tok → 200 t/s
        # r2 上报思考：窗口 = completed − started = 8000ms，240 tok → 30 t/s
        # 会话均 = 1240 / 13 s = 95.4（算术平均 115.0 不是这个口径）
        rows = [self.row("r1", 1_000_000, 1_002_000, 1_007_000, 1000),
                self.row("r2", 1_010_000, 1_012_000, 1_018_000, 240, reasoning=100)]
        self.assertEqual(self.snap_avg(rows), 95.4)

    def test_window_and_status_filters_match_last_tps_discipline(self):
        base = [self.row("r1", 1_000_000, 1_002_000, 1_007_000, 1000)]
        self.assertEqual(self.snap_avg(base), 200.0)
        # failed 行、无窗行（缺首字且缺 started_at）、窗口 <200ms 的碎段都不进分母
        extra = base + [
            self.row("f1", 1_010_000, 1_011_000, 1_012_000, 5000, status="failed"),
            self.row("n1", None, None, 1_028_000, 5000),
            self.row("t1", 1_030_000, 1_030_900, 1_031_000, 5000),   # 100ms 碎段，无效
        ]
        self.assertEqual(self.snap_avg(extra), 200.0)

    def test_aux_and_subagent_sources_excluded(self):
        rows = [self.row("r1", 1_000_000, 1_002_000, 1_007_000, 1000),
                self.row("x1", 1_010_000, 1_012_000, 1_017_000, 99999, source="session_title"),
                self.row("x2", 1_020_000, 1_022_000, 1_027_000, 99999, source="subagent")]
        self.assertEqual(self.snap_avg(rows), 200.0)

    def test_no_completed_rows_yields_zero(self):
        self.assertEqual(self.snap_avg([self.row("f1", 1_000_000, 1_001_000, 1_002_000,
                                                  1000, status="failed")]), 0)
        self.assertEqual(self.snap_avg([]), 0)

    def test_avg_tps_follows_cover_set_window(self):
        # 落章 provider（斜率 0）含思考段按首字窗口计入会话均：每行 500 tok / 5s → 100.0；
        # covers 丢失时窗口前移 started_at（8s）→ 62.5，系统性偏低——回归由此锁定
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        for i in range(6):
            con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (f"c{i}", "s", "t", "main_turn", "", "prov-covers", "model-x", "completed",
                         1_000_000 + 1000 * i, 1_000_000 + 1000 * i + 3000, 1_000_000 + 1000 * i + 8000,
                         7000, 2500, 10, 500, 100 + 50 * i, 0, 0, 510, 0, 0, 0))
        self.assertEqual(zusage._session_snapshot(con, "s", {"context_window": 200000})["avg_tps"], 100.0)

    def test_light_and_empty_snapshots_carry_zero_avg(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    ("r1", "s", "t", "main_turn", "", "account:test", "GLM-5.3", "completed",
                     1_000_000, 1_002_000, 1_007_000, 7000, 2000, 10, 1000, 0, 0, 0, 1010, 0, 0, 0))
        self.assertEqual(zusage._light_snapshot(con, "s", {"context_window": 200000})["avg_tps"], 0)
        self.assertEqual(zusage._empty_snapshot("s", {"context_window": 200000})["avg_tps"], 0)


class SpeedSegmentsTests(unittest.TestCase):
    """速度 tooltip 柱状图数据源：session 快照行 speed_segs——v250 起按轮（turn_id）聚合，
    最近 ≤10 轮已完成 main_turn 有效速度段（一次提问的全部请求合并为一柱）。轮速度 =
    轮内有效行 Σoutput ÷ Σ生成窗口（avg_tps/逐问同款口径：_row_gen_ms 窗口 + 200ms–1h
    过滤，辅助源与子代理行不计）。v 保留原始浮点（柱高与档位按原始值判断，显示层才
    取一位小数），t = 轮内最后完成时间毫秒，按轮完成时间升序；随段携带悬停卡明细
    m/i/o/n/c（m=轮内最大输出有效行模型、i/o=已完成行输入/输出合计、n=已完成请求数、
    c=轮预估费用 USD，价表模块缺失/计价失败省略）；轻量/空行给 []（结构完整）。"""

    def setUp(self):
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())

    def snap(self, rows, sid="s"):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values (?, 't')", (sid,))
        for r in rows:
            con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", r)
        return zusage._session_snapshot(con, sid, {"context_window": 200000})

    def segs(self, rows, sid="s"):
        return self.snap(rows, sid)["speed_segs"]

    def row(self, rid, start, ft, completed, output, reasoning=0, source="main_turn",
            status="completed", model="GLM-5.3", turn="t", provider="account:test"):
        return (rid, "s", turn, source, "", provider, model, status, start, ft,
                completed, completed - start if start is not None else None,
                ft - start if (ft and start is not None) else None,
                10, output, reasoning, 0, 0, output + 10, 0, 0, 0)

    def test_segments_ascending_with_raw_values(self):
        # r1 无思考：窗口 5000ms → 200 t/s；r2 上报思考：started 窗口 8000ms → 30 t/s
        segs = self.segs([self.row("r1", 1_000_000, 1_002_000, 1_007_000, 1000, turn="t1"),
                          self.row("r2", 1_010_000, 1_012_000, 1_018_000, 240, reasoning=100, turn="t2")])
        self.assertEqual([round(s["v"], 6) for s in segs], [200.0, 30.0])
        self.assertEqual([s["t"] for s in segs], [1_007_000, 1_018_000])
        # 轮级明细随段携带：模型、输入/输出合计、请求数
        self.assertEqual([s.get("m") for s in segs], ["GLM-5.3", "GLM-5.3"])
        self.assertEqual([(s["i"], s["o"], s["n"]) for s in segs], [(10, 1000, 1), (10, 240, 1)])

    def test_values_are_not_rounded(self):
        # 2333ms 窗口 → 428.633... 保留原始浮点（round 后的 428.6 会破坏「档位按原始值判断」）
        v = self.segs([self.row("r1", 0, 1_000, 3_333, 1000, turn="t1")])[0]["v"]
        self.assertNotEqual(v, round(v, 1))
        self.assertAlmostEqual(v, 1000 / 2.333, places=6)

    def test_turn_aggregates_all_requests_of_one_question(self):
        # 同一轮两次请求（一次无思考 5s 窗口 + 一次上报思考 started 窗口 8s）合并为一柱：
        # v = (1000+240)/(5+8)；碎段（100ms）与无窗行（缺首字且缺 started_at）不进速度分母但计入 n/i/o 与完成时间
        segs = self.segs([self.row("r1", 1_000_000, 1_002_000, 1_007_000, 1000, turn="t1"),
                          self.row("r2", 1_010_000, 1_012_000, 1_018_000, 240, reasoning=100, turn="t1"),
                          self.row("g1", 1_019_000, 1_019_100, 1_019_200, 5000, turn="t1"),
                          self.row("n1", None, None, 1_028_000, 5000, turn="t1")])
        self.assertEqual(len(segs), 1)
        seg = segs[0]
        self.assertAlmostEqual(seg["v"], 1240 / 13.0, places=6)
        self.assertEqual(seg["t"], 1_028_000)   # 轮内最后完成（含无效碎段）
        self.assertEqual(seg["m"], "GLM-5.3")   # 有效行中最大输出行的模型
        self.assertEqual((seg["i"], seg["o"], seg["n"]), (40, 11240, 4))

    def test_turn_with_only_invalid_rows_is_dropped(self):
        segs = self.segs([self.row("r1", 1_000_000, 1_002_000, 1_007_000, 1000, turn="ok"),
                          self.row("b1", None, None, 1_018_000, 5000, turn="bad"),
                          self.row("b2", 1_020_000, 1_020_500, 1_020_600, 5000, turn="bad")])
        self.assertEqual(len(segs), 1)
        self.assertEqual(segs[0]["t"], 1_007_000)

    def test_window_and_source_filters_match_avg_tps_discipline(self):
        valid = self.row("r1", 1_000_000, 1_002_000, 1_007_000, 1000, turn="t1")   # 200 t/s
        segs = self.segs([valid,
                          self.row("f1", 1_010_000, 1_011_000, 1_012_000, 5000, status="failed", turn="t2"),
                          self.row("n1", None, None, 1_028_000, 5000, turn="t3"),          # 无窗行
                          self.row("t1", 1_030_000, 1_030_900, 1_031_000, 5000, turn="t4"),     # 100ms 碎段
                          self.row("x1", 1_040_000, 1_042_000, 1_047_000, 99999, source="session_title", turn="t5"),
                          self.row("x2", 1_050_000, 1_052_000, 1_057_000, 99999, source="subagent", turn="t6")])
        self.assertEqual(len(segs), 1)
        self.assertEqual(round(segs[0]["v"], 6), 200.0)

    def test_cap_ten_keeps_most_recent(self):
        rows = [self.row(f"r{i:02d}", 1_000_000 + 10_000 * i, 1_000_000 + 10_000 * i + 2_000,
                         1_000_000 + 10_000 * i + 7_000, 1000 + i, turn=f"t{i:02d}") for i in range(25)]
        segs = self.segs(rows)
        self.assertEqual(len(segs), 10)
        self.assertEqual(segs[0]["t"], 1_000_000 + 10_000 * 15 + 7_000)   # 最旧 15 轮被滚出
        self.assertEqual(segs[-1]["t"], 1_000_000 + 10_000 * 24 + 7_000)
        self.assertTrue(all(segs[i]["t"] < segs[i + 1]["t"] for i in range(9)))

    def test_scan_fills_through_invalid_tail(self):
        # 最近 12 轮 completed 但 Python 侧无效（缺 first_token_at 且缺 started_at，无窗）：
        # 它们占掉轮窗口前 12 席，3 倍扫描窗（30 轮）必须从更早的 25 个有效轮里凑满最近 10 轮
        # （review 变异：扫描窗退化为 20 时只剩 8 轮有效，本用例必须红——无效轮必须是 completed 且
        # 位于最新端，failed 行会在 SQL 层被排除、占不到窗口）
        rows = [self.row(f"n{i}", None, None, 3_000_000 + 10_000 * i + 5_000, 5000,
                         turn=f"n{i}") for i in range(12)]
        rows += [self.row(f"r{i:02d}", 2_000_000 + 10_000 * i, 2_000_000 + 10_000 * i + 2_000,
                          2_000_000 + 10_000 * i + 7_000, 1000 + i, turn=f"t{i:02d}") for i in range(25)]
        segs = self.segs(rows)
        self.assertEqual(len(segs), 10)
        self.assertTrue(all(s["t"] < 3_000_000 for s in segs))   # 无效尾轮一个不进
        self.assertEqual(segs[-1]["t"], 2_000_000 + 10_000 * 24 + 7_000)
        self.assertEqual(segs[0]["t"], 2_000_000 + 10_000 * 15 + 7_000)   # 最旧 15 轮被滚出

    def test_covered_provider_window_applies_to_values(self):
        # 落章 provider（斜率 0）含思考段按首字窗口：每轮 500 tok ÷ 5s → 100.0
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        for i in range(6):
            con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (f"c{i}", "s", f"w{i}", "main_turn", "", "prov-covers", "model-x", "completed",
                         1_000_000 + 1000 * i, 1_000_000 + 1000 * i + 3000, 1_000_000 + 1000 * i + 8000,
                         7000, 2500, 10, 500, 100 + 50 * i, 0, 0, 510, 0, 0, 0))
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        segs = zusage._session_snapshot(con, "s", {"context_window": 200000})["speed_segs"]
        self.assertEqual([round(s["v"], 1) for s in segs], [100.0] * 6)

    def test_null_turn_id_rows_group_as_one_segment(self):
        segs = self.segs([self.row("r1", 1_000_000, 1_002_000, 1_007_000, 1000, turn=None),
                          self.row("r2", 1_010_000, 1_012_000, 1_018_000, 1000, turn=None)])
        self.assertEqual(len(segs), 1)
        self.assertEqual((segs[0]["t"], segs[0]["n"]), (1_018_000, 2))

    def test_cost_field_follows_pricing_module(self):
        # 价表模块在：c 为非负数值（未知模型计 0 亦合法）；模块缺失：c 省略不显假 0
        segs = self.segs([self.row("r1", 1_000_000, 1_002_000, 1_007_000, 1000, turn="t1")])
        if zusage._pricing is None:
            self.assertNotIn("c", segs[0])
        else:
            self.assertIsInstance(segs[0].get("c"), float)
            self.assertGreaterEqual(segs[0]["c"], 0.0)
        with mock.patch.object(zusage, "_pricing", None):
            segs = self.segs([self.row("r1", 1_000_000, 1_002_000, 1_007_000, 1000, turn="t1")])
        self.assertNotIn("c", segs[0])

    def test_cost_is_provider_sensitive_with_numeric_anchor(self):
        # 同模型不同 provider 牌价不同（glm-4.5-air 在 account:bigmodel-* 提示下与其它 provider 价目不同），
        # c 必须按 (model, provider) 消歧取价——provider 维度静默丢失（变异 a5b）在此即红
        if zusage._pricing is None:
            self.skipTest("token_pricing 模块缺失")
        rows = [self.row("r1", 1_000_000, 1_002_000, 1_007_000, 1000, turn="t1",
                         model="glm-4.5-air", provider="account:bigmodel-individual-coding-plan"),
                self.row("r2", 1_010_000, 1_012_000, 1_018_000, 1000, turn="t2",
                         model="glm-4.5-air", provider="other-provider")]
        segs = self.segs(rows)
        ref_bigmodel, _ = zusage._pricing.merge_model_costs(
            [("glm-4.5-air", "account:bigmodel-individual-coding-plan", 10, 1000, 0, 0)])
        ref_other, _ = zusage._pricing.merge_model_costs(
            [("glm-4.5-air", "other-provider", 10, 1000, 0, 0)])
        self.assertNotEqual(ref_bigmodel, ref_other, "双 provider 参考价应不同（内置表漂移时先改本锚）")
        self.assertAlmostEqual(segs[0]["c"], ref_bigmodel, places=6)
        self.assertAlmostEqual(segs[1]["c"], ref_other, places=6)

    def test_turn_window_order_deterministic_on_tied_completion(self):
        # 两轮 max(completed_at) 同毫秒时轮次序由 turn_id 次级排序键决定（渲染端「第 N 轮」编号稳定）
        rows = [self.row("rB", 1_000_000, 1_002_000, 1_007_000, 1000, turn="tB"),
                self.row("rA", 1_010_000, 1_012_000, 1_017_000, 1000, turn="tA")]
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        for r in rows:
            con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", r)
        segs = zusage._speed_segments(con, "s")
        self.assertEqual([s_["t"] for s_ in segs], [1_007_000, 1_017_000])   # 按轮完成时间升序，tB 在前
        keys = con.execute(
            """select turn_id from model_usage where session_id='s' group by turn_id
               order by max(completed_at) desc, turn_id""").fetchall()
        self.assertEqual([k[0] for k in keys], ["tA", "tB"])   # 并列不存在时 tiebreak 不改变结果
        # 构造同毫秒并列：直接以窗口查询断言确定性
        con.execute("update model_usage set completed_at=1_017_000 where rowid in (1, 2)")
        keys = con.execute(
            """select turn_id from model_usage where session_id='s' group by turn_id
               order by max(completed_at) desc, turn_id""").fetchall()
        self.assertEqual([k[0] for k in keys], ["tA", "tB"], "同毫秒并列按 turn_id 升序")

    def test_light_and_empty_snapshots_carry_empty_list(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    ("r1", "s", "t", "main_turn", "", "account:test", "GLM-5.3", "completed",
                     1_000_000, 1_002_000, 1_007_000, 7000, 2000, 10, 1000, 0, 0, 0, 1010, 0, 0, 0))
        self.assertEqual(zusage._light_snapshot(con, "s", {"context_window": 200000})["speed_segs"], [])
        self.assertEqual(zusage._empty_snapshot("s", {"context_window": 200000})["speed_segs"], [])


class ProjectTodayAggTests(unittest.TestCase):
    """v303 项目级 / v301 今日级聚合的口径补锁（review 变异猎杀发现零覆盖）：
    项目 avg_tps = 跨会话分片 Σ有效输出 ÷ Σ生成窗口的加权合成，且只计 main_turn
    （辅助/子代理行不计——会话均同款纪律）；今日 avg_duration/avg_ttft 两列过滤
    main_turn 且 >0，与同卡 avg_tps（main_turn）可比，否则子代理行稀释均值。"""

    def setUp(self):
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())

    @staticmethod
    def _db():
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        return con

    @staticmethod
    def _row(rid, sid, source, start, ft, completed, output, reasoning=0, duration=None):
        return (rid, sid, "t", source, "", "account:test", "GLM-5.3", "completed", start, ft,
                completed, duration if duration is not None else completed - start,
                ft - start if ft else None, 10, output, reasoning, 0, 0, output + 10, 0, 0, 0)

    def _insert(self, con, rows):
        for r in rows:
            con.execute("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", r)

    def test_project_avg_tps_weighted_synthesis_main_turn_only(self):
        con = self._db()
        self.addCleanup(con.close)
        con.execute("insert into session (id, title, project_id, directory) values ('s1','a','p1','/w/a')")
        con.execute("insert into session (id, title, project_id, directory) values ('s2','b','p1','/w/a')")
        self._insert(con, [
            # s1: 1000 tok / 5s = 200 t/s；s2 上报思考: 240 tok / 8s = 30 t/s → 合成 1240/13s = 95.4
            self._row("r1", "s1", "main_turn", 1_000_000, 1_002_000, 1_007_000, 1000),
            self._row("r2", "s2", "main_turn", 1_010_000, 1_012_000, 1_018_000, 240, reasoning=100),
            # 子代理行有完全有效的生成窗口——只有 main_turn 过滤能排除它（变异 d 的守卫）
            self._row("x1", "s1", "subagent", 1_020_000, 1_021_000, 1_022_000, 99999),
        ])
        proj = zusage._project_usage(con, "s1")
        self.assertEqual(proj["avg_tps"], 95.4)
        self.assertEqual(proj["sessions"], 2)
        self.assertEqual(proj["requests"], 3)   # 请求数含子代理行（卡片 scope 标签「全部请求」口径）

    def test_project_avg_tps_zero_when_no_rated_rows(self):
        con = self._db()
        self.addCleanup(con.close)
        con.execute("insert into session (id, title, project_id, directory) values ('s1','a','p1','/w/a')")
        # 缺首字且缺 started_at=无有效生成窗口（avg_tps 0）且 duration<=0（avg_duration_ms 0）
        self._insert(con, [self._row("f1", "s1", "main_turn", None, None, 1_002_000,
                                     1000, duration=0)])
        proj = zusage._project_usage(con, "s1")
        self.assertEqual(proj["avg_tps"], 0)
        self.assertEqual(proj["avg_duration_ms"], 0)   # duration<=0 不进均值分子分母

    def test_today_avg_columns_filter_main_turn_and_nonpositive(self):
        con = self._db()
        self.addCleanup(con.close)
        con.execute("insert into session (id, title) values ('s','t')")
        self._insert(con, [
            self._row("r1", "s", "main_turn", 1_000_000, 1_002_000, 1_007_000, 1000),   # dur 7000 / ttft 2000
            self._row("x1", "s", "subagent", 1_010_000, 1_011_000, 1_012_000, 99999),   # dur 2000 有效但不计
            self._row("r2", "s", "main_turn", 1_020_000, 1_022_000, 1_027_000, 500, duration=0),  # dur 0 不计
        ])
        r = zusage._today_usage(con, 0, 2_000_000)
        self.assertEqual(r[12], 7000.0)   # avg duration: main_turn 且 >0（子代理稀释=4500、含 0=3500，都不等）
        self.assertEqual(r[13], 2000.0)   # avg ttft 同口径
        self.assertEqual(r[0], 3)         # 计数列保持全请求口径不变


class PeakSnapshotGateTests(unittest.TestCase):
    """快照 peak 段门控：与 speed_history 同旗同边界——
    serve 非 lean 与桌面 json 带、缺省不带；远端子查询（ZUSAGE_REMOTE_CHILD=1）与手机
    中继 lean 请求不带；价表模块缺失降级 None 不拖垮整帧。"""

    def snap(self, **kw):
        cfg = kw.pop("cfg", None)
        if cfg is None:
            cfg = {"context_window": 200000}
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        proxy = mock.Mock(wraps=con)
        proxy.close = mock.Mock()
        with mock.patch.object(zusage, "connect", return_value=proxy), \
             mock.patch.object(zusage, "load_config", return_value=cfg), \
             mock.patch.object(zusage, "_AGG_CACHE", {}), \
             mock.patch.object(zusage, "_scan_session_ids", return_value=[]), \
             mock.patch.object(zusage, "_remote_setup", return_value=None):
            return zusage.snapshot("s", **kw)

    def frame(self, argv, env=None, stdin_data=None):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        con.commit()
        out = io.StringIO()
        with mock.patch.object(zusage, "connect", return_value=con), \
             mock.patch.object(zusage, "load_config", return_value={"context_window": 1}), \
             mock.patch.dict("os.environ", env or {}, clear=False), \
             mock.patch.object(zusage.sys, "stdout", out), \
             mock.patch.object(zusage.sys, "stdin", io.StringIO((stdin_data or "") + "\n")):
            zusage.main(argv)
        return json.loads(out.getvalue())

    def test_gate_default_off_explicit_on(self):
        self.assertNotIn("peak", self.snap())
        g = self.snap(include_peak=True)["peak"]["glm_plan"]
        self.assertIsInstance(g["is_peak"], bool)
        self.assertIsInstance(g["next_change_at"], int)
        self.assertEqual([f[0] for f in g["factors"]],
                         ["glm-5.4", "glm-5.3", "glm-5.3-flash", "glm-5.3-flashx"])

    def test_config_pins_plan_version_into_snapshot(self):
        # v545 配置钉代际管道：config.pricing.peak_plan_version → 快照 version_override
        #（变异审查 H：整条管道曾被证零覆盖，配置侧断链全绿）
        base = {"context_window": 200000}
        cfg = dict(base, pricing={"peak_plan_version": " V3 "})
        g = self.snap(include_peak=True, cfg=cfg)["peak"]["glm_plan"]
        self.assertEqual(g["version_override"], "v3")
        cfg = dict(base, pricing={"peak_plan_version": "v2"})
        g = self.snap(include_peak=True, cfg=cfg)["peak"]["glm_plan"]
        self.assertEqual(g["version_override"], "v2")
        # 非法值与非 dict pricing 安全归一空串（pricing 段损坏不能让快照崩）
        for pricing in ({"peak_plan_version": "max"}, {"peak_plan_version": "V1"},
                        {"peak_plan_version": 7}, 7, None):
            cfg = dict(base, pricing=pricing)
            g = self.snap(include_peak=True, cfg=cfg)["peak"]["glm_plan"]
            self.assertEqual(g["version_override"], "", "pricing=%r 应归一空串" % (pricing,))

    def test_pricing_module_missing_degrades_none(self):
        with mock.patch.object(zusage, "_pricing", None):
            self.assertIsNone(self.snap(include_peak=True)["peak"])

    def test_pricing_module_failure_degrades_none(self):
        with mock.patch.object(zusage._pricing, "peak_snapshot_segment",
                               side_effect=RuntimeError("boom")):
            self.assertIsNone(self.snap(include_peak=True)["peak"])

    def test_remote_child_json_keeps_stdout_contract(self):
        d = self.frame(["json", "s"], {"ZUSAGE_REMOTE_CHILD": "1"})
        self.assertNotIn("peak", d, "远端子查询 stdout 不夹带桌面增强字段")

    def test_desktop_oneshot_json_has_peak(self):
        d = self.frame(["json", json.dumps({"sids": ["s"], "scopes": []})])
        self.assertIn("peak", d, "常驻进程回退帧缺 peak 段会让倍率徽标整体静默")

    def test_serve_lean_frame_omits_peak(self):
        request = json.dumps({"sids": ["s"], "scopes": [], "lean": True})
        d = self.frame(["serve"], stdin_data=request)
        self.assertNotIn("peak", d, "手机中继 lean 请求不计算峰谷段")

    def test_serve_frame_has_peak(self):
        request = json.dumps({"sids": ["s"], "scopes": []})
        d = self.frame(["serve"], stdin_data=request)
        self.assertIn("peak", d)


class SpeedAuditHardeningTests(unittest.TestCase):
    """v540 速度审计 Python 侧反例回归：三态 covers（异构中转站负覆写与 fail-closed）、
    _COVERS_CACHE 水位/跨库隔离、row_gen_ms 边界安全（2026-12-18 起无首字回退 started_at
    窗口、思考行缺 started_at 仍无窗）与子会话豁免。"""

    def setUp(self):
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
        zusage._INCR_STATES.clear()

    @staticmethod
    def _seed(con, rid, sid, provider, model, start, ft, ct, output,
              reasoning=0, status="completed", source="main_turn", ttft=None):
        con.execute("insert or ignore into session (id, title) values (?, 't')", (sid,))
        t_val = (ft - start) if (ttft is None and ft is not None and start is not None) else ttft
        con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (rid, sid, "turn1", source, "", provider, model, status, start, ft, ct,
             (ct - start) if (ct is not None and start is not None) else 0,
             t_val, 10, output, reasoning, 0, 0, output + 10, 0, 0, 0),
        )

    def test_heterogeneous_provider_negative_override_and_fail_closed(self):
        import usage_stats
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        # 同一中转站 relay-mix 混跑：m-covers（20 条，斜率 0）与 m-pre（6 条，斜率 20）
        for i in range(20):
            self._seed(con, f"c{i}", "s1", "relay-mix", "m-covers",
                       1_000_000 + i * 10000, 1_002_000 + i * 10000, 1_007_000 + i * 10000,
                       500, reasoning=100 + 50 * i, ttft=2000)
        for i in range(6):
            r = 100 + 50 * i
            self._seed(con, f"p{i}", "s1", "relay-mix", "m-pre",
                       2_000_000 + i * 20000, 2_000_000 + i * 20000 + 20 * r,
                       2_000_000 + i * 20000 + 20 * r + 5000,
                       500, reasoning=r, ttft=20 * r)
        # 新模型仅 2 条样本（<5）
        for i in range(2):
            self._seed(con, f"n{i}", "s1", "relay-mix", "m-new",
                       3_000_000 + i * 10000, 3_002_000 + i * 10000, 3_007_000 + i * 10000,
                       500, reasoning=100 + 50 * i, ttft=2000)
        # 纯净首块 provider（只有 covers 模型 + 1 个 <5 样本新模型）
        for i in range(6):
            self._seed(con, f"h{i}", "s2", "clean-prov", "m-a",
                       4_000_000 + i * 10000, 4_002_000 + i * 10000, 4_007_000 + i * 10000,
                       500, reasoning=100 + 50 * i, ttft=2000)
        # 失败/负 ttft/空 provider 行不污染分类
        for i in range(6):
            self._seed(con, f"err{i}", "s3", "err-prov", "m-err",
                       5_000_000 + i * 10000, 5_002_000 + i * 10000, 5_007_000 + i * 10000,
                       500, reasoning=100 + 50 * i, status="failed", ttft=2000)
            self._seed(con, f"ep{i}", "s3", "", "m-empty",
                       6_000_000 + i * 10000, 6_002_000 + i * 10000, 6_007_000 + i * 10000,
                       500, reasoning=100 + 50 * i, ttft=2000)

        rules = usage_stats.query_first_token_cover_rules(con)
        self.assertTrue(rules.covers("relay-mix", "m-covers"))
        self.assertFalse(rules.covers("relay-mix", "m-pre"), "模型级负覆写不得回退到 provider")
        self.assertFalse(rules.covers("relay-mix", "m-new"), "异构中转站下新模型(<5)须 fail-closed")
        self.assertIn("relay-mix", rules.heterogeneous)
        self.assertTrue(rules.covers("clean-prov", "m-a"))
        self.assertTrue(rules.covers("clean-prov", "m-b"), "同构 provider 新模型可沿用 provider 兜底")
        self.assertFalse(rules.covers("err-prov", "m-err"), "failed 行不进 covers")
        self.assertFalse(rules.covers("", "m-empty"), "空 provider_id 不进 covers")
        # 冻结函数仍返回 frozenset[str]
        legacy = usage_stats.query_first_token_covers(con)
        self.assertIsInstance(legacy, frozenset)
        self.assertNotIn("err-prov", legacy)
        self.assertNotIn("", legacy)
        # 直接锁定 FirstTokenCoverRules.covers 的防御分支（即使手工构造含冲突的 by_provider 也遵守负覆写与异构 fail-closed）
        manual = usage_stats.FirstTokenCoverRules(
            by_model={("p", "m-pre"): False, ("p", "m-ok"): True},
            by_provider={"p"},
            heterogeneous={"p"},
        )
        self.assertFalse(manual.covers("p", "m-pre"), "显式模型级 False 不得回退 by_provider")
        self.assertTrue(manual.covers("p", "m-ok"))
        self.assertFalse(manual.covers("p", "m-unknown"), "异构集合内未知模型必须 fail-closed")

    def test_covers_cache_isolates_databases_and_flips_on_rowid_advance(self):
        import contextlib, tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as td:
            p1 = Path(td) / "db1.sqlite"
            p2 = Path(td) / "db2.sqlite"
            with contextlib.closing(sqlite3.connect(str(p1))) as c1, \
                 contextlib.closing(sqlite3.connect(str(p2))) as c2:
                for c in (c1, c2):
                    c.row_factory = sqlite3.Row
                    c.executescript(SCHEMA)
                # db1: prov-x 有 4 条（未满 5，不 covers）
                for i in range(4):
                    self._seed(c1, f"a{i}", "s1", "prov-x", "m1",
                               1_000_000 + i * 10000, 1_003_000 + i * 10000, 1_008_000 + i * 10000,
                               500, reasoning=100 + 50 * i, ttft=3000)
                c1.commit()
                st1 = zusage._incr_get(c1)
                self.assertFalse(st1.covers.covers("prov-x", "m1"))
                # 插入第 5 条触发翻转：不等待 60s TTL 立刻生效并重建增量状态
                self._seed(c1, "a4", "s1", "prov-x", "m1",
                           1_040_000, 1_043_000, 1_048_000,
                           500, reasoning=300, ttft=3000)
                c1.commit()
                st1_after = zusage._incr_get(c1)
                self.assertIsNot(st1_after, st1, "covers 翻转应触发增量状态重建")
                self.assertTrue(st1_after.covers.covers("prov-x", "m1"))
                # db2: 同名 prov-x 斜率 20（前置思考）——60s 内切换不串味
                for i in range(6):
                    r = 100 + 50 * i
                    self._seed(c2, f"b{i}", "s2", "prov-x", "m1",
                               2_000_000 + i * 20000, 2_000_000 + i * 20000 + 20 * r,
                               2_000_000 + i * 20000 + 20 * r + 5000,
                               500, reasoning=r, ttft=20 * r)
                c2.commit()
                rules2 = zusage._provider_first_token_cover_rules(c2)
                self.assertFalse(rules2.covers("prov-x", "m1"), "不同数据库文件不得复用旧 _COVERS_CACHE")

    def test_row_gen_ms_boundaries_and_fallback_parity(self):
        import usage_stats
        nan = float("nan")
        base = {"first_token_at": 2000, "completed_at": 4000, "started_at": 1000,
                "reasoning_tokens": 0, "model_id": "glm", "provider_id": "p", "output_tokens": 200,
                "time_to_first_token_ms": 1000}
        # 1. completed_at=NaN 拒绝；ft=NaN/0/bool 视为无首字 → 回退 started_at 窗口（两实现同构，不返回 NaN）
        row = dict(base, completed_at=nan)
        self.assertIsNone(usage_stats.row_gen_ms(row))
        with mock.patch.object(zusage, "_shared_row_gen_ms", None):
            self.assertIsNone(zusage._row_gen_ms(row))
        for no_ft in ({"first_token_at": nan}, {"first_token_at": 0}, {"first_token_at": True}):
            row = dict(base, **no_ft)
            self.assertEqual(usage_stats.row_gen_ms(row), 3000)
            with mock.patch.object(zusage, "_shared_row_gen_ms", None):
                self.assertEqual(zusage._row_gen_ms(row), 3000)
        # 2. 场景 5：思考行缺 started_at 或 st>=ct → 返回 None（对齐 request_stats，不回退 ct-ft）
        for bad_st in (None, 5000, nan):
            row = dict(base, reasoning_tokens=100, started_at=bad_st)
            self.assertIsNone(usage_stats.row_gen_ms(row))
            self.assertIsNone(usage_stats.request_stats(row)["genMs"])
            with mock.patch.object(zusage, "_shared_row_gen_ms", None):
                self.assertIsNone(zusage._row_gen_ms(row))
        # 3. 无首字（含思考）：窗口回退 started_at（ct-st=3000），row_gen_ms 与 request_stats 同值
        row_s4 = dict(base, reasoning_tokens=100, first_token_at=None)
        self.assertEqual(usage_stats.row_gen_ms(row_s4), 3000)
        self.assertEqual(usage_stats.request_stats(row_s4)["genMs"], 3000)
        # 4. 负 reasoning_tokens 视为无思考（内联回退同构）
        row_neg = dict(base, reasoning_tokens=-5)
        self.assertEqual(usage_stats.row_gen_ms(row_neg), 2000)
        with mock.patch.object(zusage, "_shared_row_gen_ms", None):
            self.assertEqual(zusage._row_gen_ms(row_neg), 2000)

    def test_last_valid_rate_filters_aux_on_main_and_allows_subagent_child(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        # 主会话：最新 main_turn 缺首字，次新 compact 辅助行有高速，最早 main_turn 为 100 t/s
        con.execute("insert into session (id, title) values ('s_main', 'main')")
        self._seed(con, "m1", "s_main", "p", "glm", 1_000_000, 1_001_000, 1_006_000, 500, source="main_turn")   # 100 t/s
        self._seed(con, "c1", "s_main", "p", "glm", 1_010_000, 1_011_000, 1_012_000, 900, source="compact")     # 900 t/s 辅助
        self._seed(con, "m2", "s_main", "p", "glm", 1_020_000, None, 1_025_000, 500, source="main_turn")        # 缺首字
        snap_main = zusage._session_snapshot(con, "s_main", {"context_window": 200000})
        self.assertEqual(snap_main["last"]["tps"], 100.0, "主会话回查不得被 compact 辅助行污染")
        # 子代理只读分栏：只有 subagent 行，不得被 main_turn 过滤清零
        con.execute("insert into session (id, title, parent_id) values ('sess_subagent_1', 'sub', 's_main')")
        self._seed(con, "sub1", "sess_subagent_1", "p", "glm", 1_030_000, 1_031_000, 1_036_000, 400, source="subagent")  # 80 t/s
        snap_sub = zusage._session_snapshot(con, "sess_subagent_1", {"context_window": 200000})
        self.assertEqual(snap_sub["last"]["tps"], 80.0, "子代理只读分栏不得被 main_turn 过滤清零")


class FoundationBaselineLockTests(unittest.TestCase):
    """RaxBox Foundation P01 基线锁：桌面 JSON 快照
    顶层键集与 CLI 成功路径报表在此前的锁面里没有逐键/逐段覆盖（P01 行为锁盘点的两处
    弱区）。只锁「既有键仍在、成功路径可渲染」，不阻止有意新增键。"""

    def _fixture_con(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        at = 1_000_000
        con.execute(
            "insert into model_usage (id, agent, provider_id, model_id, query_source, status,"
            " started_at, completed_at, output_tokens) values (?,?,?,?,?,?,?,?,?)",
            ("r1", "", "account:bigmodel-individual-coding-plan", "m", "main_turn", "completed", at, at, 10))
        return con

    @staticmethod
    def _patches(con):
        return [mock.patch.object(zusage, "connect", return_value=con),
                mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}),
                mock.patch.object(zusage, "_cached_agg", side_effect=lambda key, fn: fn()),
                mock.patch.object(zusage, "_scan_session_ids", return_value=[("s", 1_000_000)]),
                mock.patch.object(zusage, "_remote_setup", return_value=None),
                # 两个全局态从真机配置泄漏进判定（R10A/R09A 第一轮）：锚点语言由 _LANG 决定、
                # mock 连接无宿主标记时 host_of/snapshot 走 resolve_host 读真实 env/config——都钉死。
                mock.patch.object(zusage, "_LANG", "zh"),
                mock.patch.object(zusage, "_HOST_OVERRIDE", "zcode")]

    def test_snapshot_top_level_keys_are_superset_of_frozen_contract(self):
        # 桌面主桥/overlay/CLI json/serve 消费端按既有顶层键读快照，删键或改名即坏帧。
        # 冻结集 = P01 基线审计（2026-12）时 zcode 快照的无条件核心键；桌面增强门控键
        # （speed_history/speed_days/peak/all_projects/worktrees 及 *_rev）默认 flags 下
        # 不产出，各有专属锁；compactions 的快照层门控暂无专属测试，不在此锁面。
        con = self._fixture_con()
        patches = self._patches(con)
        with contextlib.ExitStack() as stack:   # 全部补丁必须应用：全局态钉死漏挂即假红（R09B 第二轮 MAJOR）
            for patch in patches:
                stack.enter_context(patch)
            snap = zusage.snapshot(force_sid="s")
        for key in ("host", "caps", "local_error", "session", "last_turn", "last", "today",
                    "remote_today", "remote_error", "remote_errors", "remote_targets",
                    "not_local", "provider_fallback", "scnet_estimate", "fx",
                    "remote_enabled", "known_sids", "context_window", "context_auto",
                    "code", "ctx_exc", "tools", "recent"):
            self.assertIn(key, snap)
        self.assertEqual(snap["host"], "zcode")

    def test_cli_now_and_today_success_path_renders_report(self):
        # CLI 成功路径此前只有失败路径退出码锁（exit 1/2）；渲染入口因重构崩溃时
        # 只有这里能按成功路径抓住。锚点只钉报表头标志与首节标题（zh 为缺省语言）。
        # 每个命令单独夹具：main() 的 finally 会关闭 mock 注入的连接，复用即「库已关闭」。
        for cmd, anchor in (("now", "当前会话"), ("today", "今日")):
            with self.subTest(cmd=cmd):
                con = self._fixture_con()
                patches = self._patches(con)
                buf = io.StringIO()
                with contextlib.ExitStack() as stack:   # 同上：全部补丁逐个挂
                    for patch in patches:
                        stack.enter_context(patch)
                    stack.enter_context(contextlib.redirect_stdout(buf))
                    self.assertEqual(zusage.main([cmd]), 0)   # 成功路径退出码 0（旧输出契约）
                out = buf.getvalue()
                self.assertIn("■", out, cmd + " 报表应输出 ■ 报表头")
                self.assertIn(anchor, out)
                self.assertNotIn("Traceback", out)

    def test_snapshot_today_db_error_degrades_instead_of_crash(self):
        # 基线既存缺陷（P01 审查 R10C 实测复现）：today 聚合先于明细绑定炸掉时，
        # except 只重绑 4 个名字，today_cost/today_detail 未绑定 → 组帧
        # UnboundLocalError 丢整帧（主泵每 tick 调 snapshot，schema 漂移/瞬时错误即触发）。
        # 修后行为：today 零值、local_error 带原因、cost_usd 按不可得省略、整帧照常组装。
        con = self._fixture_con()
        con.executescript("drop table model_usage")   # 今日聚合与扫描必炸（no such table）
        patches = self._patches(con)
        with contextlib.ExitStack() as stack:
            for patch in patches:
                stack.enter_context(patch)
            snap = zusage.snapshot(force_sid="s")   # 修复前此处抛 UnboundLocalError
        self.assertEqual(snap["today"]["total"], 0)
        self.assertEqual(snap["today"]["avg_tps"], 0)
        self.assertTrue(snap["local_error"], "local_error 应带 sqlite 错误原因")
        self.assertNotIn("cost_usd", snap["today"], "cost 不可得即省略，不伪造 0")
        self.assertNotIn("models", snap["today"], "明细与 cost 同源同绑，一并省略（R09D MINOR 对称断言）")
        self.assertEqual(snap["session"]["sid"], "")   # 本地明细不可用：会话分片空值形
        self.assertEqual(snap["not_local"], ["s"], "force sid 未在本地命中，标记 not_local 供远端补齐")


if __name__ == "__main__":
    unittest.main()
