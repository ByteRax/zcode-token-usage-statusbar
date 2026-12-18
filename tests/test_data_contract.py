# -*- coding: utf-8 -*-
"""P04 数据契约锁定（specs/raxbox-foundation.md §4 + data-events.md 候选契约）。

只锁 usage_stats.py / token_rate.py（插件副本）/ zusage._session_snapshot 的既有语义，
不发明期望、不改产品代码。D01 真实 0 vs 缺失，D02 cache/reasoning 语义，D04 去重，
D06 时间窗口边界，D07 旧投影跨出口对账（契约核心）。

运行：python3 -B -m unittest discover -s tests -p 'test_data_contract.py'
（或 python3 -B -m unittest tests.test_data_contract）
"""
import atexit
import importlib.util
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
PLUGIN = REPO / "plugins" / "zcode-token-usage-statusbar"

# 环境隔离先行：token_rate 在导入期按 env 求 DB_PATH/STATE_FILE，绝不触真实用户库与状态文件。
# （R08T 第一轮 BLOCKER：import 期改 env 必须在模块加载完成后立即恢复——discover 单进程
#   下泄漏会打红 test_db_path_resolution 的 env 优先级用例；atexit 来不及。）
_TMPDIR = tempfile.mkdtemp(prefix="zusage-data-contract-")
atexit.register(shutil.rmtree, _TMPDIR, True)
_ENV_KEYS = ("ZCODE_USAGE_DB", "ZUSAGE_RATE_STATE_FILE")
_ENV_SAVED = {k: os.environ.get(k) for k in _ENV_KEYS}
os.environ["ZCODE_USAGE_DB"] = os.path.join(_TMPDIR, "unused-db.sqlite")
os.environ["ZUSAGE_RATE_STATE_FILE"] = os.path.join(_TMPDIR, "unused-state.json")

if str(PLUGIN) not in sys.path:
    sys.path.append(str(PLUGIN))   # token_rate 依赖同目录的 runtime_lock


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


usage_stats = load("data_contract_usage_stats", REPO / "usage_stats.py")
token_rate = load("data_contract_token_rate", PLUGIN / "token_rate.py")

# 模块加载完成即恢复进程 env（三个被测模块已在导入期固化各自的 DB_PATH/STATE_FILE）
for _k, _v in _ENV_SAVED.items():
    if _v is None:
        os.environ.pop(_k, None)
    else:
        os.environ[_k] = _v
del _k, _v
zusage = load("data_contract_zusage", REPO / "zusage.py")

# 只建 _session_snapshot 实际读取的表与列（与 tests/test_statusbar_rate.py 同款夹具）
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

BASE = 1_000_000


class DataContractTests(unittest.TestCase):
    def setUp(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        self.con = con

    def insert_row(self, rid, started_at, completed_at, first_token_at="unset",
                   output_tokens=100, reasoning_tokens=0, input_tokens=10,
                   cache_read_tokens=0, model="GLM-5.3", turn_id="turn1",
                   status="completed", query_source="main_turn", provider="account:test",
                   or_replace=False):
        """按 test_statusbar_rate.py 同款 22 列全量插入；first_token_at 缺省跟随窗口语义由调用方显式给。"""
        if first_token_at == "unset":
            first_token_at = started_at
        duration_ms = (completed_at - started_at) if started_at is not None else None
        self.con.execute(
            ("insert or replace into " if or_replace else "insert into ")
            + "model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (rid, "s", turn_id, query_source, "", provider, model, status, started_at,
             first_token_at, completed_at, duration_ms,
             (completed_at - first_token_at) if first_token_at else None,
             input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, 0,
             output_tokens + (input_tokens or 0), 0, 0, 0))

    def fetch(self, rid):
        return self.con.execute("select * from model_usage where id=?", (rid,)).fetchone()

    def all_rows(self):
        return self.con.execute("select * from model_usage order by id").fetchall()

    # ---------- D01：真实 0 vs 缺失 ----------

    def test_D01_missing_and_true_zero_normalize_together_in_every_projection(self):
        """D01: 现实现把 NULL 与 0 一起归一为 0（input_tokens or 0 / coalesce(sum,…,0)），
        request_stats 则完全不投影 input——各出口均不区分「缺失」与「真实 0」。
        data-events.md 要求二者区分：此为按实现锁定的现状语义（差异已记台账）。"""
        # r_z：真实 0 输入；r_n：输入缺失（NULL）。其余列一致。
        self.insert_row("r_z", BASE, BASE + 1000, first_token_at=BASE + 500,
                        output_tokens=50, input_tokens=0, cache_read_tokens=0)
        self.insert_row("r_n", BASE + 2000, BASE + 3000, first_token_at=BASE + 2500,
                        output_tokens=50, input_tokens=None, cache_read_tokens=None)
        z_row, n_row = self.fetch("r_z"), self.fetch("r_n")
        # request_stats 不投影 input：无 inputTokens/cacheRead 键，缺失与 0 无从区分
        z_item = usage_stats.request_stats(z_row)
        n_item = usage_stats.request_stats(n_row)
        self.assertNotIn("inputTokens", z_item)
        self.assertNotIn("cacheRead", z_item)
        self.assertEqual(z_item["outputTokens"], n_item["outputTokens"])
        # token_rate.to_item（逐问出口）：NULL 与 0 同为 0
        self.assertEqual(token_rate.to_item(z_row)["inputTokens"], 0)
        self.assertEqual(token_rate.to_item(n_row)["inputTokens"], 0)
        self.assertEqual(token_rate.to_item(n_row)["cacheRead"], 0)
        # usage_stats.scope_totals（会话累计出口）：两行合计 totalInput==0
        t = usage_stats.scope_totals(self.all_rows())
        self.assertEqual(t["totalInput"], 0)
        self.assertEqual(t["totalCacheRead"], 0)
        # zusage._session_snapshot（快照出口）：coalesce 归一同款；最近请求 input 为 NULL 时 ctx 回 0
        snap = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        self.assertEqual(snap["input"], 0)
        self.assertEqual(snap["ctx"], 0)

    # ---------- D02：cache / reasoning 语义 ----------

    def test_D02_totals_keep_four_columns_independent_and_never_re_add(self):
        """D02: input 已含 cache_read、output 已含 reasoning——投影四列独立返回，
        速率分子用完整 output（不二次加 reasoning），聚合不产生 input+cache 或
        output+reasoning 的二次相加结果。"""
        self.insert_row("r1", BASE - 5000, BASE + 5000, first_token_at=BASE,
                        output_tokens=300, reasoning_tokens=100,
                        input_tokens=1000, cache_read_tokens=400)
        t = usage_stats.scope_totals(self.all_rows())
        self.assertEqual(t["totalInput"], 1000, "input 已含 cache_read：不再加 400")
        self.assertEqual(t["totalCacheRead"], 400, "cache_read 独立分列")
        self.assertEqual(t["totalOutput"], 300, "output 已含 reasoning：不再加 100")
        self.assertEqual(t["totalReasoning"], 100, "reasoning 独立分列")
        # 速率分子 = 完整 output（含思考），不是 visible output：10000ms 窗口 300 token → 30 t/s
        item = usage_stats.request_stats(self.fetch("r1"))
        self.assertEqual(item["ratedOutput"], 300)
        self.assertEqual(item["tokPerSec"], 30)
        agg = usage_stats.aggregate_requests([token_rate.to_item(self.fetch("r1"))])
        self.assertEqual(agg["totalOutput"], 300)
        self.assertEqual(agg["totalReasoning"], 100)
        self.assertEqual(agg["ratedOutput"], 300)
        # 聚合形状锁：aggregate_requests 根本没有 input/cache 维度（无二次相加的载体）
        self.assertNotIn("totalInput", agg)
        self.assertNotIn("totalCacheRead", agg)
        self.assertNotIn("visibleOutput", agg)
        # token_rate 会话累计出口同形状
        session = token_rate.session_aggregate(
            self.con, *token_rate.scope_for(self.con, "s"), [token_rate.to_item(self.fetch("r1"))])
        self.assertEqual(session["totalInput"], 1000)
        self.assertEqual(session["totalCacheRead"], 400)
        self.assertEqual(session["totalOutput"], 300)
        self.assertEqual(session["totalReasoning"], 100)

    # ---------- D04：去重 ----------

    def test_D04_aggregation_layers_count_every_row_no_session_request_reconcile(self):
        """D04: 聚合层（aggregate_requests / scope_totals / session_aggregate）对
        (session, request) 无去重或 partial/terminal reconcile——每行计一次请求、
        逐行累计；去重只存在于存储层主键。"""
        # 同 (session, turn) 两条不同 id 的行（如重试/补写产生的重复投影）
        self.insert_row("r1", BASE, BASE + 1000, first_token_at=BASE + 400,
                        output_tokens=100, turn_id="turn1")
        self.insert_row("r2", BASE + 2000, BASE + 3000, first_token_at=BASE + 2400,
                        output_tokens=100, turn_id="turn1")
        items = [token_rate.to_item(r) for r in self.all_rows()]
        agg = usage_stats.aggregate_requests(items)
        self.assertEqual(agg["requests"], 2)
        self.assertEqual(agg["totalOutput"], 200, "同 (session, request) 语义的重复行不被合并")
        t = usage_stats.scope_totals(self.all_rows())
        self.assertEqual(t["requests"], 2)
        self.assertEqual(t["totalOutput"], 200)
        session = token_rate.session_aggregate(self.con, *token_rate.scope_for(self.con, "s"), items)
        self.assertEqual(session["requests"], 2)
        # 去重的实际位置是存储主键：同 id 覆写只留一行
        self.insert_row("r1", BASE, BASE + 1000, first_token_at=BASE + 400,
                        output_tokens=999, turn_id="turn1", or_replace=True)   # 同主键覆写
        self.assertEqual(self.con.execute("select count(*) from model_usage").fetchone()[0], 2)
        t2 = usage_stats.scope_totals(self.all_rows())
        self.assertEqual(t2["requests"], 2)
        self.assertEqual(t2["totalOutput"], 200 + 999 - 100, "覆写行按新值计一次")

    # ---------- D06：时间窗口 ----------

    def _gen(self, rid, ft, ct, st=BASE, reasoning=0, model="GLM-5.3", output=100,
             provider="account:test"):
        self.insert_row(rid, st, ct, first_token_at=ft, output_tokens=output,
                        reasoning_tokens=reasoning, model=model, provider=provider)
        return self.fetch(rid)

    def test_D06_first_token_window_guards_and_started_window_fallback(self):
        """D06: 首字有效按思考形态选窗（含思考/Claude 非 covers 用 started_at，且 started
        无效同样是 None——v540：不静默回退 ct-ft 虚高）；首字缺失/非正（宿主对直出工具
        调用的请求常不记首字）回退 started_at 取最宽诚实窗口（2026-12-18 放宽 v540 的
        「缺首字即 unrated」），started_at 也无效才无窗；completed<=first_token 视为
        损坏行不兜底；无思考行窗口=ct-ft。"""
        # 无思考：completed_at - first_token_at
        row = self._gen("ok", BASE + 1000, BASE + 3000)
        self.assertEqual(usage_stats.row_gen_ms(row), 2000)
        # 首字缺失/非正：回退 started_at 窗口（ct - st = 3000）
        self.assertEqual(usage_stats.row_gen_ms(self._gen("no_ft", None, BASE + 3000)), 3000)
        self.assertEqual(usage_stats.row_gen_ms(self._gen("zero_ft", 0, BASE + 3000)), 3000)
        self.assertEqual(usage_stats.row_gen_ms(self._gen("neg_ft", -5, BASE + 3000)), 3000)
        # started_at 也无效（缺失/不早于完成）：才回到无窗
        self.assertIsNone(usage_stats.row_gen_ms(self._gen("no_ft_no_st", None, BASE + 3000, st=None)))
        self.assertIsNone(usage_stats.row_gen_ms(self._gen("no_ft_eq_st", None, BASE + 3000, st=BASE + 3000)))
        # 完成不晚于首字（首字在场但被反超＝损坏行）：无窗，不兜底
        self.assertIsNone(usage_stats.row_gen_ms(self._gen("eq", BASE + 3000, BASE + 3000)))
        self.assertIsNone(usage_stats.row_gen_ms(self._gen("back", BASE + 3000, BASE + 1000)))
        # 缺首字行经回退后可评分：genMs=ct-st，不再是 missingGenerationWindow
        item = usage_stats.request_stats(self.fetch("no_ft"))
        self.assertEqual(item["genMs"], 3000)
        self.assertIsNone(item["rateUnavailableReason"])
        # 含思考默认 started 窗口：ct - st
        row = self._gen("think", BASE + 1000, BASE + 5000, st=BASE, reasoning=200)
        self.assertEqual(usage_stats.row_gen_ms(row), 5000)
        # 思考行 started 缺失/无效：无窗（None），不回退首字窗口
        self.assertIsNone(usage_stats.row_gen_ms(self._gen("think_no_st", BASE + 1000, BASE + 5000,
                                                           st=None, reasoning=200)))
        self.assertIsNone(usage_stats.row_gen_ms(self._gen("think_eq_st", BASE + 1000, BASE + 5000,
                                                           st=BASE + 5000, reasoning=200)))
        self.assertIsNone(usage_stats.row_gen_ms(self._gen("think_back_st", BASE + 1000, BASE + 5000,
                                                           st=BASE + 6000, reasoning=200)))
        item = usage_stats.request_stats(self.fetch("think_no_st"))
        self.assertEqual(item["rateUnavailableReason"], "missingGenerationWindow")
        # Claude 系列（hides_reasoning，reasoning 恒 0）同走 started 窗口
        row = self._gen("claude", BASE + 1000, BASE + 5000, st=BASE, model="claude-opus-5-5")
        self.assertEqual(usage_stats.row_gen_ms(row), 5000)
        self.assertIsNone(usage_stats.row_gen_ms(self._gen("claude_no_st", BASE + 1000, BASE + 5000,
                                                           st=None, model="claude-opus-5-5")))

    def test_D06_first_token_cover_rules_override_window_choice(self):
        """D06: 「首块即落章」规则把思考行的窗口改回首字窗口——模型级判定优先于
        provider 级（含负覆写 False），旧 frozenset[str] 入参按 provider 命中。"""
        pid, mid = "account:test", "glm-x"
        row = self._gen("covered", BASE + 1000, BASE + 5000, st=BASE,
                        reasoning=200, model=mid, provider=pid)
        # 模型级 True：首字窗口
        rules_model = usage_stats.FirstTokenCoverRules(by_model={(pid, mid): True})
        self.assertEqual(usage_stats.row_gen_ms(row, rules_model), 4000)
        # 模型级负覆写 False 优先于 provider 级 True：仍走 started 窗口
        rules_neg = usage_stats.FirstTokenCoverRules(by_model={(pid, mid): False}, by_provider={pid})
        self.assertEqual(usage_stats.row_gen_ms(row, rules_neg), 5000)
        # provider 级 True（无模型级条目）：首字窗口
        self.assertEqual(usage_stats.row_gen_ms(row, usage_stats.FirstTokenCoverRules(by_provider={pid})), 4000)
        # 旧 frozenset[str] 入参保持兼容
        self.assertEqual(usage_stats.row_gen_ms(row, frozenset({pid})), 4000)
        self.assertEqual(usage_stats.row_gen_ms(row, frozenset()), 5000)
        # scope_totals 与 request_stats 同一判定：provider 级覆盖时会话评分窗口改回首字
        self.insert_row("covered2", BASE + 11000, BASE + 15000, first_token_at=BASE + 12000,
                        output_tokens=400, reasoning_tokens=100, model=mid, provider=pid)
        t = usage_stats.scope_totals(self.all_rows(), covers=frozenset({pid}))
        self.assertEqual(t["ratedGenMs"], 4000 + 3000)
        t2 = usage_stats.scope_totals(self.all_rows(), covers=frozenset())
        self.assertEqual(t2["ratedGenMs"], 5000 + 4000)

    def test_D06_rating_window_bounds_are_half_open_200ms_to_1h(self):
        """D06: 可评分窗口为半开区间 [MIN_GEN_MS=200, MAX_GEN_MS=3_600_000)：
        199ms 与整 1h 不可评分（genMs 原样保留、rated 归 0），200ms 与 1h-1ms 可评分；
        scope_totals 的 ratedOutput/ratedGenMs 与 request_stats 同界。"""
        def gen_at(rid, duration, output=100):
            self.insert_row(rid, BASE, BASE + duration, first_token_at=BASE,
                            output_tokens=output)
            return self.fetch(rid)
        low = usage_stats.request_stats(gen_at("low", 199))
        self.assertEqual(low["genMs"], 199, "越界行的生成窗口原样保留，不钳制")
        self.assertEqual(low["rateUnavailableReason"], "generationWindowOutOfRange")
        self.assertEqual(low["ratedOutput"], 0)
        self.assertEqual(low["unratedOutput"], 100)
        self.assertIsNone(low["tokPerSec"])
        ok = usage_stats.request_stats(gen_at("ok", 200))
        self.assertIsNone(ok["rateUnavailableReason"])
        self.assertEqual(ok["tokPerSec"], 500)   # 100 token / 0.2s
        high = usage_stats.request_stats(gen_at("high", usage_stats.MAX_GEN_MS))
        self.assertEqual(high["genMs"], usage_stats.MAX_GEN_MS)
        self.assertEqual(high["rateUnavailableReason"], "generationWindowOutOfRange")
        self.assertIsNone(high["tokPerSec"])
        inner = usage_stats.request_stats(gen_at("inner", usage_stats.MAX_GEN_MS - 1))
        self.assertIsNone(inner["rateUnavailableReason"])
        self.assertEqual(inner["ratedOutput"], 100)
        # 无输出不评分（窗口合法也无效）
        no_out = usage_stats.request_stats(gen_at("no_out", 2000, output=0))
        self.assertEqual(no_out["rateUnavailableReason"], "noOutput")
        # scope_totals 同界：四行中只有 200ms 与 1h-1ms 进评分分量
        t = usage_stats.scope_totals(self.all_rows())
        self.assertEqual(t["requests"], 5)
        self.assertEqual(t["totalOutput"], 100 * 4)   # 0 输出行不贡献总量
        self.assertEqual(t["ratedOutput"], 200)
        self.assertEqual(t["ratedGenMs"], 200 + (usage_stats.MAX_GEN_MS - 1))


class CrossProjectionTests(unittest.TestCase):
    """D07：同一夹具行集在三个出口的对账（契约核心）。"""

    def setUp(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('s', 't')")
        self.con = con

    def test_D07_same_fixture_rows_reconcile_across_usage_stats_token_rate_and_snapshot(self):
        """D07: usage_stats.request_stats+aggregate_requests、token_rate.to_item+
        session_aggregate 与 zusage._session_snapshot（avg_tps / 会话总量 / last.tps 回退）
        对同一行集产出一致：总量逐值相等、加权均逐值相等、逐行投影恒等。"""
        con = self.con
        # r1 无思考（首字窗口 4316ms，441 token → 102.2）
        con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ("r1", "s", "turn1", "main_turn", "", "account:test", "GLM-5.3", "completed",
             BASE, BASE + 5684, BASE + 10000, 10000, 4316, 1000, 441, 0, 400, 0, 1441, 0, 0, 0))
        # r2 含思考（started 窗口 18000ms，900 token → 50.0；思考 224 不进分子）
        con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ("r2", "s", "turn1", "main_turn", "", "account:test", "gpt-6.1-sol", "completed",
             BASE + 100000, BASE + 108000, BASE + 118000, 18000, 10000, 2000, 900, 224, 1500, 0, 2900, 0, 0, 0))
        # r3 Claude（hides_reasoning，started 窗口 5000ms，250 token → 50.0）
        con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ("r3", "s", "turn1", "main_turn", "", "account:test", "claude-opus-5-5", "completed",
             BASE + 200000, BASE + 201000, BASE + 205000, 5000, 4000, 500, 250, 0, 0, 0, 750, 0, 0, 0))
        # r4 无窗（缺首字且缺 started_at：不可评分，只进总量；completed_at 最新 → last 行）
        con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ("r4", "s", "turn2", "main_turn", "", "account:test", "GLM-5.3", "completed",
             None, None, BASE + 306173, None, None, None, 11, 0, None, 0, 11, 0, 0, 0))
        rows = con.execute(
            "select * from model_usage where status='completed' order by id").fetchall()

        # 出口 A：usage_stats.request_stats + aggregate_requests
        items_a = [usage_stats.request_stats(r) for r in rows]
        agg = usage_stats.aggregate_requests(items_a)
        self.assertEqual(agg["requests"], 4)
        self.assertEqual(agg["rated"], 3)
        self.assertEqual(agg["totalOutput"], 1602)
        self.assertEqual(agg["totalReasoning"], 224)
        self.assertEqual(agg["ratedOutput"], 1591)
        self.assertEqual(agg["genMs"], 4316 + 18000 + 5000)
        self.assertEqual(agg["tokPerSec"], 58.2)
        self.assertEqual(agg["peak"], 102.2)
        self.assertEqual(agg["unratedOutput"], 11)

        # 出口 B：token_rate.to_item + session_aggregate（会话累计一致）。
        # 注（R05R F2）：to_item 逐行委托 usage_stats.request_stats——下面的逐行恒等环
        # 是「同一实现对账」（证明 to_item 只补 input/cache 键不改共享键），真正的跨实现
        # 独立性由出口 C（zusage 自有 SQL + _turn_rate）与上方手算字面量承担。
        scope_sql, args = token_rate.scope_for(con, "s")
        items_b = [token_rate.to_item(r) for r in rows]
        for row, b in zip(rows, items_b):
            self.assertEqual(b["inputTokens"], row["input_tokens"] or 0)
            self.assertEqual(b["cacheRead"], row["cache_read_input_tokens"] or 0)
        for a, b in zip(items_a, items_b):
            for key in ("model", "outputTokens", "reasoningTokens", "ttftMs", "genMs",
                        "tokPerSec", "ratedOutput", "unratedOutput", "rateUnavailableReason"):
                self.assertEqual(a[key], b[key], key)
        rated_b = [i for i in items_b if i["tokPerSec"] is not None]
        session = token_rate.session_aggregate(con, scope_sql, args, rated_b)
        self.assertEqual(session["requests"], agg["requests"])
        self.assertEqual(session["totalOutput"], agg["totalOutput"])
        self.assertEqual(session["totalReasoning"], agg["totalReasoning"])
        self.assertEqual(session["totalInput"], 1000 + 2000 + 500 + 0)
        self.assertEqual(session["totalCacheRead"], 400 + 1500 + 0 + 0)
        self.assertEqual(session["sessionAvg"], agg["tokPerSec"], "同一加权均口径：Σ可评分输出 ÷ Σ可评分窗口")
        self.assertEqual(session["samples"], agg["rated"])
        self.assertEqual(session["max"], agg["peak"])

        # 出口 C：zusage._session_snapshot（avg_tps / 会话总量 / last.tps 向前回退）
        snap = zusage._session_snapshot(con, "s", {"context_window": 200000})
        self.assertEqual(snap["requests"], 4)
        self.assertEqual(snap["output"], 1602)
        self.assertEqual(snap["reasoning"], 224)
        self.assertEqual(snap["input"], 3500)
        self.assertEqual(snap["cache_read"], 1900)
        self.assertEqual(snap["avg_tps"], 58.2, "快照会话均与 usage_stats/token_rate 加权均同源")
        self.assertEqual(snap["last"]["tps"], 50.0,
                         "最近行 r4 缺首字不可信：向前回退到最近有效请求 r3（50.0），不用总耗时硬算")
        self.assertEqual(snap["last_turn"]["tps"], 0,
                         "turn2 只有不可评分行：本轮速率为 0，不冒充有效读数")


# ---------- P06 升格项（RaxBox Foundation §4.1 门 3 棘轮的契约面） ----------
# wb 帧 today 内层键集精确冻结：WB 快照的 today 是跨宿主消费端按名读值的承载面，
# 新增键必须显式登记字面量（依赖门禁同款棘轮见 tests/test_dependency_gate.py 门 3）。
# 夹具手法同 tests/test_hosts_workbuddy.py 的 WorkBuddyFixture：临时库 +
# WORKBUDDY_HOME 隔离（正文解析会读本机真实会话，不隔离今日聚合串味）。
import json  # noqa: E402  — P06 追加段自带上文没有的依赖
import time  # noqa: E402
from unittest import mock  # noqa: E402

# 双棘轮登记（R08AA MINOR-1）：与 tests/test_dependency_gate.py 的 WB_TODAY_KEYS 同一生产面。
WB_TODAY_FREEZE_KEYS = frozenset({
    "requests", "input", "output", "cache_read", "cache_write", "total", "reasoning",
    "retries", "started", "sessions", "new_sessions", "credits", "first_at", "last_at",
    "tool_calls", "tool_errors", "cost_usd", "cost_partial", "cost_unknown", "ctx_max",
    "models",
})


class WorkBuddyTodayFreezeTests(unittest.TestCase):
    """wb 帧 today 内层键集冻结。

    today 各键无条件构造（wb_snapshot 内联 dict，无聚合也无缺键），键集是结构
    契约：消费端（状态条/tooltip/详情中心）按名读值，缺键即坏帧、新增键须登记。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="zusage-wb-today-freeze-")
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(zusage.set_host, None)
        db_path = Path(self.tmp.name) / "workbuddy.db"
        con = sqlite3.connect(str(db_path))
        con.executescript(
            """
            create table sessions (
              id text primary key, cwd text, user_id text, title text, custom_title text,
              status text, created_at integer, updated_at integer, last_activity_at integer,
              deleted_at integer, is_playground integer default 0,
              is_background_automation integer, model text, context_window integer
            );
            create table session_usage (
              session_id text primary key, used integer not null, size integer not null,
              updated_at integer not null, credit_json text
            );
            """
        )
        now = int(time.time() * 1000)
        con.execute(
            "insert into sessions (id, cwd, user_id, title, custom_title, status, created_at,"
            " updated_at, last_activity_at, deleted_at, is_playground, is_background_automation,"
            " model, context_window) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
             ("wb-freeze-0001", "D:/work/alpha", "u1", "冻结会话", None, "working",
             now, now, now, None, 0, None,
             "deepseek-v4.1-flash", 1000000))
        con.execute(
            "insert into session_usage (session_id, used, size, updated_at, credit_json)"
            " values (?,?,?,?,?)",
            ("wb-freeze-0001", 83004, 1000000, now, json.dumps({"01a1a635": 2.5})))
        con.commit()
        con.close()
        env = mock.patch.dict(os.environ, {"ZUSAGE_WORKBUDDY_DB": str(db_path),
                                           "WORKBUDDY_HOME": self.tmp.name})
        env.start()
        self.addCleanup(env.stop)
        host = mock.patch.object(zusage, "_HOST_OVERRIDE", "workbuddy")
        host.start()
        self.addCleanup(host.stop)
        load = mock.patch.object(zusage, "load_config",
                                 return_value={"context_window": 128000})
        load.start()
        self.addCleanup(load.stop)
        if zusage._pricing is not None:
            real_configure = zusage._pricing.configure
            pricing = mock.patch.object(
                zusage._pricing, "configure",
                lambda *a, **k: real_configure({}, config_dir=self.tmp.name))
            pricing.start()
            self.addCleanup(pricing.stop)

    def test_P06_wb_today_inner_keys_exact_freeze(self):
        snap = zusage.snapshot()
        self.assertEqual(snap["host"], "workbuddy")
        self.assertEqual(set(snap["today"]), WB_TODAY_FREEZE_KEYS,
                         "wb today 内层键集漂移：新增键须显式登记 WB_TODAY_FREEZE_KEYS"
                         "（P06 升格项棘轮）")
        # 无正文 → 聚合空：cost_usd 如实 None（不写 0 假值），models 空列表
        self.assertIsNone(snap["today"]["cost_usd"])
        self.assertEqual(snap["today"]["models"], [])


if __name__ == "__main__":
    unittest.main()
