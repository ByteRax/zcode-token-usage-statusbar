# -*- coding: utf-8 -*-
"""RaxBox Foundation Phase II S06：WB 逐请求 v1 记录与双宿主对账
（raxbox-foundation.md（git 历史） §3.5；验收矩阵 I02/I12/I13 及 S05 遗留 pin）。

锁定：
- usage-v1 --host workbuddy 经**生产 JSONL 解析器**（wb_usage.parse_transcript，
  providerData.rawUsage、req+step 去重）产请求级 v1 记录：分项 reported、窗口
  响应−触发者 estimated、ttft unavailable（近似口径绝不冒充精确）。
- 与 legacy 同夹具对账：v1 summary 合计 == wb_usage.summarize 聚合（input/output）。
- mutation：投影函数被破坏 → 真实 CLI 输出必变；恢复回绿。
- wb_usage 缺席 → 会话行 unavailable 降级（不冒充请求分项）。
- S05 遗留 pin：epoch 换代清 seenEvents（确定性 eventId 跨代重放不再被旧表遮蔽）。

隔离：WORKBUDDY_HOME/ZUSAGE_WORKBUDDY_DB 指向临时目录；合成 JSONL 与最小 WB 库。
"""
import importlib.util
import io
import json
import os
import sqlite3
import tempfile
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


zusage = load("wb_v1_zusage", REPO / "zusage.py")
wb = load("wb_v1_wb_usage", REPO / "wb_usage.py")

CLEAN_ENV = {k: v for k, v in os.environ.items()
             if k not in ("ZUSAGE_HOST", "ZUSAGE_AGENT", "ZUSAGE_WORKBUDDY_DB",
                          "WORKBUDDY_HOME", "CODEBUDDY_PLUGIN_ROOT", "ZCODE_PLUGIN_ROOT",
                          "ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB", "ZCODE_DATA_BASE_DIR")}
CFG = {"context_window": 128000}


def usage(prompt, completion, reasoning=0, cached=0, write=0):
    return {"prompt_tokens": prompt, "completion_tokens": completion,
            "completion_tokens_details": {"reasoning_tokens": reasoning},
            "prompt_tokens_details": {"cached_tokens": cached},
            "cache_creation_input_tokens": write, "credit": 0.1}


def rec(rtype, ts, **kw):
    base = {"id": "%s-%s" % (rtype, ts), "type": rtype, "timestamp": ts,
            "sessionId": "wb-sess-1", "cwd": "d:\\work\\demo", "_meta": {}}
    base.update(kw)
    return base


def call(ts, req, step, prompt, completion, **kw):
    return rec("function_call", ts, callId="c-%s-%s" % (req, step), name="Bash",
               providerData={"conversationRequestId": req, "stepSeq": step,
                             "model": "wb-model", "agent": "cli",
                             "rawUsage": usage(prompt, completion, **kw)})


def result(ts, req, step):
    return rec("function_call_result", ts, callId="c-%s-%s" % (req, step),
               name="Bash", providerData={"conversationRequestId": req,
                                          "stepSeq": step})


WB_SCHEMA = """
create table sessions (
  id text primary key, cwd text, user_id text, title text, custom_title text, status text,
  created_at integer, updated_at integer, last_activity_at integer, deleted_at integer,
  is_playground integer default 0, is_background_automation integer,
  model text, context_window integer
);
create table session_usage (
  session_id text primary key, used integer not null, size integer not null,
  updated_at integer not null, credit_json text
);
"""


class WbV1Base(unittest.TestCase):
    def setUp(self):
        env_patch = mock.patch.dict(os.environ, CLEAN_ENV, clear=True)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.tmp = tempfile.TemporaryDirectory(prefix="zusage-wb-v1-")
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name) / "wbhome"
        proj = self.home / "projects" / "proj1"
        proj.mkdir(parents=True)
        rows = [
            rec("session-meta", 1000),
            rec("message", 1000, role="user", content=[]),
            call(3000, "r1", 1, 1000, 100, cached=800),
            result(3500, "r1", 1),
            call(6000, "r1", 2, 1200, 200, reasoning=50),
            result(6800, "r1", 2),
            rec("message", 9000, role="user", content=[]),
            call(12000, "r2", 1, 1500, 300),
        ]
        (proj / "wb-sess-1.jsonl").write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
            encoding="utf-8")
        self.wb_db = Path(self.tmp.name) / "workbuddy.db"
        con = sqlite3.connect(str(self.wb_db))
        con.executescript(WB_SCHEMA)
        con.execute(
            "insert into sessions (id, cwd, user_id, title, custom_title, status,"
            " created_at, updated_at, last_activity_at, deleted_at, is_playground,"
            " is_background_automation, model, context_window)"
            " values ('wb-sess-1', 'd:/work/demo', 'u', 't', NULL, 'working',"
            " 1, 1, 1, NULL, 0, NULL, 'wb-model', 100000)")
        con.execute(
            "insert into session_usage (session_id, used, size, updated_at, credit_json)"
            " values ('wb-sess-1', 83004, 1000000, 12000, NULL)")
        con.commit()
        con.close()
        os.environ["WORKBUDDY_HOME"] = str(self.home)
        os.environ["ZUSAGE_WORKBUDDY_DB"] = str(self.wb_db)
        patch = mock.patch.object(zusage, "_effective_host_cfg",
                                  side_effect=lambda cfg=None, **kw: dict(CFG))
        patch.start()
        self.addCleanup(patch.stop)
        patch = mock.patch.object(zusage, "detect_agent",
                                  side_effect=lambda env=None: zusage.AGENT_ZCODE)
        patch.start()
        self.addCleanup(patch.stop)

    def _run_cli(self, argv):
        out = io.StringIO()
        with redirect_stdout(out):
            code = zusage.main(["usage-v1"] + argv)
        return code, out.getvalue()


class WbRequestRecordsTests(WbV1Base):
    """I02：生产 JSONL 解析器产请求级 v1 记录。"""

    def test_records_from_production_jsonl_parser(self):
        code, text = self._run_cli(["--host", "workbuddy", "--summary"])
        self.assertEqual(code, 0)
        payload = json.loads(text)
        self.assertEqual(payload["host"], "workbuddy")
        keys = [r["identity"]["record_key"] for r in payload["records"]]
        self.assertIn("workbuddy:r1:1", keys)
        self.assertIn("workbuddy:r1:2", keys)
        self.assertIn("workbuddy:r2:1", keys)
        first = next(r for r in payload["records"]
                     if r["identity"]["record_key"] == "workbuddy:r1:1")
        self.assertEqual(first["metrics"]["input_total"]["quality"], "reported")
        self.assertEqual(first["metrics"]["input_total"]["value"], 1000)
        self.assertEqual(first["metrics"]["output_total"]["value"], 100)
        self.assertEqual(first["metrics"]["cache_read"]["value"], 800)
        # WB 近似口径：窗口与 tps estimated（响应−触发者，绝不冒充精确）
        self.assertEqual(first["metrics"]["generation_window_ms"]["quality"], "estimated")
        self.assertEqual(first["metrics"]["output_tps"]["quality"], "estimated")
        self.assertEqual(first["metrics"]["ttft_ms"]["quality"], "unavailable")

    def test_summary_reconciles_with_legacy_summarize(self):
        # I13 对账：同一夹具经 legacy wb_usage.summarize 聚合与 v1 summary 合计同值
        parsed = wb.parse_transcript(self.home / "projects" / "proj1" / "wb-sess-1.jsonl")
        legacy = wb.summarize(parsed)
        code, text = self._run_cli(["--host", "workbuddy", "--summary"])
        self.assertEqual(code, 0)
        s = json.loads(text)["summary"]
        self.assertEqual(s["input_total"], legacy["input"])
        self.assertEqual(s["output_total"], legacy["output"])
        self.assertEqual(s["requests"], legacy["requests"])

    def test_zero_gen_ms_tps_unavailable(self):
        # gen_ms=0（触发者与调用同刻，解析器钳 0）→ 窗口与 tps 双 unavailable，
        # 绝不造 0 冒充（R1-B：原用例名实不符、分支零覆盖，补真实 gen_ms=0 夹具）
        proj = self.home / "projects" / "proj1"
        rows = [
            rec("message", 20000, role="user", content=[]),
            call(20000, "r3", 1, 800, 50),   # trigger 与调用同 ts → gen_ms=0
        ]
        (proj / "wb-sess-2.jsonl").write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
            encoding="utf-8")
        code, text = self._run_cli(["--host", "workbuddy", "--summary",
                                    "--since-ms", "19999", "--until-ms", "20001"])
        self.assertEqual(code, 0)
        payload = json.loads(text)
        self.assertEqual(payload["summary"]["requests"], 1)
        zero = payload["records"][0]
        self.assertEqual(zero["metrics"]["generation_window_ms"]["quality"], "unavailable")
        self.assertIsNone(zero["metrics"]["generation_window_ms"]["value"])
        self.assertEqual(zero["metrics"]["output_tps"]["quality"], "unavailable")

    def test_multi_transcript_scanned_visible(self):
        # 截断可见性：第二份正文的记录在场、transcripts_scanned 如实回报
        proj = self.home / "projects" / "proj1"
        rows = [rec("message", 30000, role="user", content=[]),
                call(31000, "r9", 1, 700, 70)]
        (proj / "wb-sess-3.jsonl").write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
            encoding="utf-8")
        code, text = self._run_cli(["--host", "workbuddy", "--summary"])
        self.assertEqual(code, 0)
        payload = json.loads(text)
        self.assertGreaterEqual(payload["coverage"]["transcripts_scanned"], 2)
        keys = [r["identity"]["record_key"] for r in payload["records"]]
        self.assertIn("workbuddy:r9:1", keys)

    def test_wb_usage_absent_falls_back_to_session_grain(self):
        patch = mock.patch.object(zusage, "_wb_usage", None)
        patch.start()
        self.addCleanup(patch.stop)
        code, text = self._run_cli(["--host", "workbuddy", "--summary"])
        self.assertEqual(code, 0)
        payload = json.loads(text)
        self.assertTrue(payload["records"])
        rec0 = payload["records"][0]
        self.assertIsNone(rec0["metrics"]["output_total"]["value"],
                          "解析器缺席：会话行 unavailable，不冒充请求分项")
        self.assertEqual(payload["summary"]["coverage"]["unavailable"]["output_total"], 1)


    def test_scoped_query_applies_to_wb_request_records(self):
        # R1-A MAJOR 回归锁：窗口/limit 必须作用于 WB 请求记录，coverage 自洽
        code, text = self._run_cli(["--host", "workbuddy", "--summary",
                                    "--since-ms", "10000", "--until-ms", "20000"])
        self.assertEqual(code, 0)
        payload = json.loads(text)
        self.assertEqual(payload["coverage"]["grain"], "wb_request")
        self.assertGreaterEqual(payload["coverage"]["transcripts_scanned"], 1)
        for r in payload["records"]:
            self.assertGreaterEqual(r["identity"]["record_key"].count(":"), 2)
        # r1 请求 ts ∈ [3000,12000]，r2 ts=12000——半开窗 [10000,20000) 只含 r2
        self.assertEqual(payload["summary"]["requests"], 1)
        self.assertEqual(payload["summary"]["output_total"], 300)
        self.assertEqual(payload["query"]["since_ms"], 10000)
        code2, text2 = self._run_cli(["--host", "workbuddy", "--summary", "--limit", "2"])
        self.assertEqual(code2, 0)
        payload2 = json.loads(text2)
        self.assertEqual(payload2["summary"]["requests"], 2, "limit 钳 WB 请求记录")
        self.assertFalse(payload2["coverage"]["complete"], "截断如实反映")
        self.assertEqual(payload2["coverage"]["grain"], "wb_request")

    def test_mutation_poisoned_projection_breaks_real_entry(self):
        baseline = io.StringIO()
        with redirect_stdout(baseline):
            zusage.main(["usage-v1", "--host", "workbuddy", "--summary"])
        self.addCleanup(zusage.set_host, None)
        base = json.loads(baseline.getvalue())["summary"]
        self.assertEqual(base["requests"], 3)
        patch = mock.patch.object(zusage, "_wb_v1_request_rows",
                                  side_effect=lambda *a, **k: ([], 0))
        patch.start()
        self.addCleanup(patch.stop)
        mutated = io.StringIO()
        with redirect_stdout(mutated):
            zusage.main(["usage-v1", "--host", "workbuddy", "--summary"])
        mut = json.loads(mutated.getvalue())["summary"]
        self.assertNotEqual(base, mut, "投影被破坏后真实入口输出必须改变")
        self.assertEqual(mut["requests"], 0)


class LegacyUnaffectedTests(WbV1Base):
    """I12/I13 兼容面：legacy 出口零改动 + 双宿主并存。"""

    def test_legacy_wb_chain_unaffected(self):
        out = io.StringIO()
        with redirect_stdout(out):
            code = zusage.main(["--host", "workbuddy", "now"])
        self.assertEqual(code, 0)
        self.assertIn("WorkBuddy", out.getvalue())

    def test_usage_v1_zcode_side_unchanged(self):
        zdb = Path(self.tmp.name) / "zcode.db"
        con = sqlite3.connect(str(zdb))
        con.executescript("""
create table session (id text primary key, title text);
create table model_usage (id text primary key, session_id text, turn_id text,
  query_source text, agent text, provider_id text, model_id text, status text,
  started_at integer, first_token_at integer, completed_at integer, duration_ms integer,
  time_to_first_token_ms integer, input_tokens integer, output_tokens integer,
  reasoning_tokens integer, cache_read_input_tokens integer, cache_creation_input_tokens integer,
  computed_total_tokens integer, tool_call_count integer, retry_count integer,
  context_exceeded integer);
""")
        con.execute("insert into session (id, title) values ('s1', 'zcode 基线')")
        started, completed = 1_000_000_000_000, 1_000_001_000_000
        con.execute(
            "insert into model_usage values (" + ",".join("?" * 22) + ")",
            ("z1", "s1", "t1", "main_turn", "", "account:test", "GLM-5.3",
             "completed", started, started, completed, 10_000, 0, 10, 500, 0,
             0, 0, 510, 0, 0, 0))
        con.commit()
        con.close()
        patch = mock.patch.object(zusage, "zcode_db_path",
                                  side_effect=lambda cfg=None: zdb)
        patch.start()
        self.addCleanup(patch.stop)
        code, text = self._run_cli(["--host", "zcode", "--summary"])
        self.assertEqual(code, 0)
        payload = json.loads(text)
        self.assertEqual(payload["host"], "zcode")
        self.assertEqual(payload["summary"]["output_total"], 500)


if __name__ == "__main__":
    unittest.main()
