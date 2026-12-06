# -*- coding: utf-8 -*-
"""RaxBox Foundation Phase II S04：UsageRecord v1 与公共统计
（raxbox-foundation.md（git 历史） §3.3；验收矩阵 U01-U08 中纯逻辑与真实消费者面）。

锁定：
- v1 quality 不变式：unavailable ⇒ value=null；reported/derived ⇒ 非负有限
  （投影自产坏值 fail-closed）。
- zcode 行如实投影（token 分项/窗口 eligible 半开界/TTFT/tps derived）；
  wb 会话行分项/窗口/tps unavailable（绝不以会话聚合冒充请求分项）。
- usage_stats_summary：合计不混 unavailable；加权 tps=Σtokens/Σ窗口×1000；
  重复 record_key 首见保留 + duplicates 计数。
- 与既有 usage_stats.aggregate_requests 同夹具同值互证（D03 口径对账）。
- usage-v1 --summary 真实 CLI 链消费聚合（U07 生产证据）；
  mutation：quality 造 0 / 窗口判定破坏 → 真实入口必红。
"""
import importlib.util
import io
import json
import os
import sqlite3
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = load("usage_record_zusage", REPO / "zusage.py")
usage_stats = load("usage_record_usage_stats", REPO / "usage_stats.py")

CLEAN_ENV = {k: v for k, v in os.environ.items()
             if k not in ("ZUSAGE_HOST", "ZUSAGE_AGENT", "ZUSAGE_WORKBUDDY_DB",
                          "CODEBUDDY_PLUGIN_ROOT", "ZCODE_PLUGIN_ROOT",
                          "ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB", "ZCODE_DATA_BASE_DIR")}
CFG = {"context_window": 128000}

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
"""

NOW = int(time.time() * 1000)


def row(rid="req-1", window=10_000, output=100, ttft=1):
    """自洽行：无思考 GLM 行的 legacy 窗口 = completed − first_token = window
    （started = NOW − window − 1、ft = NOW − window、completed = NOW）。"""
    started = NOW - window - 1
    return {"id": rid, "session_id": "sess-1", "turn_id": "turn1",
            "query_source": "main_turn", "provider_id": "account:test",
            "model_id": "GLM-5.3", "status": "completed",
            "started_at": started, "first_token_at": started + 1,
            "completed_at": NOW, "duration_ms": window,
            "time_to_first_token_ms": ttft,
            "input_tokens": 10, "output_tokens": output, "reasoning_tokens": 0,
            "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0,
            "computed_total_tokens": (output or 0) + 10, "tool_call_count": 0,
            "retry_count": 0, "context_exceeded": 0}


class QualityInvariantTests(unittest.TestCase):
    def test_unavailable_is_null(self):
        rec = zusage.usage_record_v1(row(), "zcode", 1)
        self.assertEqual(rec["metrics"]["output_tps"]["quality"], "derived")
        wb_row = {"session_id": "s", "updated_at": 1, "used": 5, "size": 10}
        wb = zusage.usage_record_v1(wb_row, "workbuddy", 1)
        for name, metric in wb["metrics"].items():
            self.assertIsNone(metric["value"], name)
            self.assertEqual(metric["quality"], "unavailable", name)

    def test_negative_or_nan_fail_closed(self):
        with self.assertRaises(ValueError):
            zusage._v1_metric(-1, "reported", "t", "m", 0)
        with self.assertRaises(ValueError):
            zusage._v1_metric(float("nan"), "derived", "t", "m", 0)
        with self.assertRaises(ValueError):
            zusage._v1_metric(float("inf"), "reported", "t", "m", 0)
        with self.assertRaises(ValueError):
            zusage._v1_metric(True, "reported", "t", "m", 0)

    def test_ttft_non_positive_unavailable(self):
        # S04 R2 修复 pin：ttft<=0 → unavailable/null（不击穿整条查询、错误码不错标）
        for bad in (0, -5):
            rec = zusage.usage_record_v1(row(rid="t%d" % bad, ttft=bad), "zcode", 1)
            self.assertEqual(rec["metrics"]["ttft_ms"]["quality"], "unavailable")
            self.assertIsNone(rec["metrics"]["ttft_ms"]["value"])

    def test_window_eligible_half_open(self):
        eligible = zusage.usage_record_v1(row(window=200), "zcode", 1)
        self.assertTrue(eligible["rate_sample"]["eligible"])
        too_short = zusage.usage_record_v1(row(window=199), "zcode", 1)
        self.assertFalse(too_short["rate_sample"]["eligible"])
        too_long = zusage.usage_record_v1(row(window=3_600_000), "zcode", 1)
        self.assertFalse(too_long["rate_sample"]["eligible"])
        boundary = zusage.usage_record_v1(row(window=3_599_999), "zcode", 1)
        self.assertTrue(boundary["rate_sample"]["eligible"])

    def test_identity_and_tps(self):
        rec = zusage.usage_record_v1(row(rid="req-9", window=1_000, output=100),
                                     "zcode", 1)
        self.assertEqual(rec["identity"]["record_key"], "zcode:req-9")
        self.assertEqual(rec["schema_version"], "1")
        self.assertAlmostEqual(rec["metrics"]["output_tps"]["value"], 100.0)


class SummaryTests(unittest.TestCase):
    def test_aggregation_weighted_tps(self):
        recs = [
            zusage.usage_record_v1(row(rid="a", window=1_000, output=100), "zcode", 1),
            zusage.usage_record_v1(row(rid="b", window=3_000, output=300), "zcode", 1),
        ]
        s = zusage.usage_stats_summary(recs)
        self.assertEqual(s["requests"], 2)
        self.assertEqual(s["input_total"], 20)
        self.assertEqual(s["output_total"], 400)
        # Σtokens/Σwindow×1000 = 400/4000×1000 = 100.0（不是两条 tps 的算术平均）
        self.assertEqual(s["aggregate_tps"], 100.0)
        self.assertEqual(s["rated_requests"], 2)
        self.assertTrue(s["coverage"]["rated"])
        self.assertEqual(s["coverage"]["duplicates"], 0)

    def test_zero_or_missing_output_is_unrated(self):
        # S04 R1 MAJOR 修复锁：rated 集合要求 output>0（与 legacy noOutput 规则一致）
        zero = zusage.usage_record_v1(row(rid="z0", output=0), "zcode", 1)
        self.assertFalse(zero["rate_sample"]["eligible"])
        self.assertIsNone(zero["metrics"]["output_tps"]["value"])
        missing = zusage.usage_record_v1(row(rid="z1", output=None), "zcode", 1)
        self.assertFalse(missing["rate_sample"]["eligible"])
        legacy_zero = usage_stats.aggregate_requests(
            [usage_stats.request_stats(row(rid="z0", output=0), frozenset())])
        self.assertEqual(legacy_zero["tokPerSec"], None,
                         "legacy 同类行 unrated，两口径一致")

    def test_unavailable_not_counted_as_zero(self):
        wb = zusage.usage_record_v1({"session_id": "s", "updated_at": 1,
                                     "used": 5, "size": 10}, "workbuddy", 1)
        zc = zusage.usage_record_v1(row(), "zcode", 1)
        s = zusage.usage_stats_summary([wb, zc])
        self.assertEqual(s["input_total"], 10, "wb unavailable 不得造 0 混入")
        self.assertEqual(s["coverage"]["unavailable"]["input_total"], 1)
        self.assertEqual(s["coverage"]["unavailable"]["output_total"], 1)
        self.assertEqual(s["sessions"], 2)

    def test_duplicate_record_key_first_wins(self):
        r1 = zusage.usage_record_v1(row(rid="dup"), "zcode", 1)
        r2 = zusage.usage_record_v1(row(rid="dup", output=999), "zcode", 1)
        s = zusage.usage_stats_summary([r1, r2])
        self.assertEqual(s["requests"], 1)
        self.assertEqual(s["coverage"]["duplicates"], 1)
        self.assertEqual(s["output_total"], 100, "首见保留")

    def test_reconciles_with_legacy_aggregate(self):
        # D03 口径互证：同一行走 legacy usage_stats.aggregate_requests 与 v1
        # rate_sample，加权 tps 同值（窗口判定阈值常量同源）
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('sess-1', 't')")
        started, completed = NOW - 30_000, NOW - 20_000
        con.execute(
            "insert into model_usage values (" + ",".join("?" * 22) + ")",
            ("req-x", "sess-1", "turn1", "main_turn", "", "account:test",
             "GLM-5.3", "completed", started, started + 1_000, completed,
             completed - started, 1_000, 10, 100, 0, 0, 0, 110, 0, 0, 0))
        covers = frozenset()
        legacy = usage_stats.aggregate_requests(
            [usage_stats.request_stats(r, covers)
             for r in con.execute("select * from model_usage").fetchall()])
        v1 = zusage.usage_stats_summary(
            [zusage.usage_record_v1(dict(r), "zcode", 1)
             for r in con.execute("select * from model_usage").fetchall()])
        self.assertEqual(legacy["tokPerSec"], v1["aggregate_tps"],
                         "同夹具同值互证（窗口半开界同源）")
        self.assertEqual(legacy["totalOutput"], v1["output_total"])


class SummaryCliTests(unittest.TestCase):
    """U07：真实 CLI 链消费 --summary。"""

    def setUp(self):
        env_patch = mock.patch.dict(os.environ, CLEAN_ENV, clear=True)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.tmp = tempfile.TemporaryDirectory(prefix="zusage-usage-record-")
        self.addCleanup(self.tmp.cleanup)
        self.zcode_db = Path(self.tmp.name) / "zcode.db"
        con = sqlite3.connect(str(self.zcode_db))
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('sess-1', '基线会话')")
        con.execute("insert into model_usage values (" + ",".join("?" * 22) + ")",
                    ("req-1", "sess-1", "turn1", "main_turn", "", "account:test",
                     "GLM-5.3", "completed", NOW - 30_000, NOW - 30_000,
                     NOW - 20_000, 10_000, 1_000, 10, 100, 0, 0, 0, 110, 0, 0, 0))
        con.commit()
        con.close()
        patch = mock.patch.object(zusage, "zcode_db_path",
                                  side_effect=lambda cfg=None: self.zcode_db)
        patch.start()
        self.addCleanup(patch.stop)
        patch = mock.patch.object(zusage, "_effective_host_cfg",
                                  side_effect=lambda cfg=None, **kw: dict(CFG))
        patch.start()
        self.addCleanup(patch.stop)
        patch = mock.patch.object(zusage, "detect_agent",
                                  side_effect=lambda env=None: zusage.AGENT_ZCODE)
        patch.start()
        self.addCleanup(patch.stop)

    def test_cli_summary_consumes_records(self):
        out = io.StringIO()
        with redirect_stdout(out):
            code = zusage.main(["usage-v1", "--summary"])
        self.assertEqual(code, 0)
        payload = json.loads(out.getvalue())
        self.assertEqual(payload["schema_version"], "1")
        self.assertEqual(len(payload["records"]), 1)
        self.assertIn("summary", payload)
        self.assertEqual(payload["summary"]["output_total"], 100)
        self.assertEqual(payload["summary"]["aggregate_tps"], 10.0)

    def test_mutation_quality_zeroing_breaks_real_entry(self):
        # 断路变异：夹具行 output_tokens=None（真实缺失形态），基线 summary 标
        # unavailable=1；把投影的「unavailable 造 0」旧病注入后真实 CLI 链输出必须
        # 改变（coverage.unavailable 归零 = 质量分层被破坏）
        self._seed_row_with_missing_output()
        baseline = io.StringIO()
        with redirect_stdout(baseline):
            zusage.main(["usage-v1", "--summary"])
        self.addCleanup(zusage.set_host, None)
        self.assertEqual(
            json.loads(baseline.getvalue())["summary"]["coverage"]["unavailable"]
            ["output_total"], 1, "夹具前置：缺失 output 必须先被如实分层")
        original = zusage.usage_record_v1

        def poisoned(row_dict, host_id, observed_at_ms=None, covers=frozenset()):
            rec = original(row_dict, host_id, observed_at_ms, covers)
            for metric in rec["metrics"].values():
                if metric["value"] is None:
                    metric["value"] = 0   # 模拟「unavailable 造 0」旧病
                    metric["quality"] = "reported"
            return rec
        patch = mock.patch.object(zusage, "usage_record_v1",
                                  side_effect=poisoned)
        patch.start()
        self.addCleanup(patch.stop)
        mutated = io.StringIO()
        with redirect_stdout(mutated):
            zusage.main(["usage-v1", "--summary"])
        base_payload = json.loads(baseline.getvalue())
        mut_payload = json.loads(mutated.getvalue())
        self.assertNotEqual(
            base_payload["summary"], mut_payload["summary"],
            "quality 规则被破坏后真实入口输出必须改变")

    def _seed_row_with_missing_output(self):
        con = sqlite3.connect(str(self.zcode_db))
        con.execute(
            "insert into model_usage values (" + ",".join("?" * 22) + ")",
            ("req-miss", "sess-1", "turn1", "main_turn", "", "account:test",
             "GLM-5.3", "completed", NOW - 30_000, NOW - 29_000,
             NOW - 20_000, 10_000, 1_000, 10, None, 0, 0, 0, 10, 0, 0, 0))
        con.commit()
        con.close()

    def test_covers_wiring_reaches_production_chain(self):
        # S04 R2 修复 pin：usage_v1_query 必须把规则查询结果传入投影——covers=
        # {provider} 时思考行窗口=ct−ft（covered 语义）；接线被删（恒空集）时
        # 思考行走 ct−st，本断言红。
        con = sqlite3.connect(str(self.zcode_db))
        con.execute(
            "insert into model_usage values (" + ",".join("?" * 22) + ")",
            ("req-think", "sess-1", "turn1", "main_turn", "", "account:test",
             "GLM-5.3", "completed", NOW - 20_000, NOW - 12_000, NOW,
             20_000, 8_000, 10, 100, 1_000, 0, 0, 110, 0, 0, 0))
        con.commit()
        con.close()
        # 行事实：st=NOW−20000、ft=NOW−12000、ct=NOW → ct−ft=12000、ct−st=20000
        patch = mock.patch.object(zusage, "_provider_first_token_cover_rules",
                                  side_effect=lambda con, wm=None, use_cache=True:
                                      frozenset({"account:test"}))
        patch.start()
        self.addCleanup(patch.stop)
        out = io.StringIO()
        with redirect_stdout(out):
            code = zusage.main(["usage-v1", "--summary"])
        self.assertEqual(code, 0)
        payload = json.loads(out.getvalue())
        think = next(r for r in payload["records"]
                     if r["identity"]["record_key"] == "zcode:req-think")
        self.assertEqual(think["metrics"]["generation_window_ms"]["value"], 12_000,
                         "covers 接线承重：covered 思考行窗口=ct−ft")

    def test_cli_survives_bad_ttft_row(self):
        # S04 R2 修复 pin：ttft<=0 行投影 unavailable，CLI 链 exit 0（不击穿）
        con = sqlite3.connect(str(self.zcode_db))
        con.execute(
            "insert into model_usage values (" + ",".join("?" * 22) + ")",
            ("req-bad-ttft", "sess-1", "turn1", "main_turn", "", "account:test",
             "GLM-5.3", "completed", NOW - 30_000, NOW - 30_000, NOW - 20_000,
             10_000, -5, 10, 100, 0, 0, 0, 110, 0, 0, 0))
        con.commit()
        con.close()
        out = io.StringIO()
        with redirect_stdout(out):
            code = zusage.main(["usage-v1", "--summary"])
        self.assertEqual(code, 0)
        payload = json.loads(out.getvalue())
        bad = next(r for r in payload["records"]
                   if r["identity"]["record_key"] == "zcode:req-bad-ttft")
        self.assertEqual(bad["metrics"]["ttft_ms"]["quality"], "unavailable")

    def test_mutation_window_threshold_breaks_real_entry(self):
        # 断路变异（规格 §3.3 三件套之三）：破坏窗口半开界判定 → 真实 CLI 链的
        # summary 必须改变（rated 归零 / aggregate_tps 变 None）
        baseline = io.StringIO()
        with redirect_stdout(baseline):
            zusage.main(["usage-v1", "--summary"])
        self.addCleanup(zusage.set_host, None)
        base = json.loads(baseline.getvalue())["summary"]
        self.assertTrue(base["coverage"]["rated"], "夹具前置：基线应有 rated 样本")
        patch = mock.patch.object(zusage, "_RECORD_MIN_GEN_MS", 10 ** 9)
        patch.start()
        self.addCleanup(patch.stop)
        mutated = io.StringIO()
        with redirect_stdout(mutated):
            zusage.main(["usage-v1", "--summary"])
        mut = json.loads(mutated.getvalue())["summary"]
        self.assertNotEqual(base, mut)
        self.assertFalse(mut["coverage"]["rated"])


if __name__ == "__main__":
    unittest.main()
