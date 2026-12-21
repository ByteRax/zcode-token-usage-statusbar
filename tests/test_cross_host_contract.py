# -*- coding: utf-8 -*-
"""跨宿主贯通契约（RaxBox Foundation P05，验收矩阵 I01/I02/I03）。

I01（ZCode 侧）：合成 SQLite（model_usage 22 列全量列，schema 与 test_statusbar_rate 同款）
→ 真实 connect/_scan_session_ids/_cached_agg 生产查询路由跑 zusage.snapshot(force_sid=...)，
与 usage_stats.request_stats 的逐请求产出对账；全程只读（文件字节与 mtime 不变）。
I02（WB 侧）：WorkBuddyFixture 同款手法（ZUSAGE_WORKBUDDY_DB 指临时库 + WORKBUDDY_HOME
隔离正文）→ zusage.snapshot() 走 wb_snapshot；wb 帧与 zcode 帧的顶层冻结键集差集=已知差异
（project/db_path vs zcode 无）；近似速度口径按 wb_usage 实现锁定（窗口=响应−触发者，
工具执行不计，<200ms 无效）。
I03（并发隔离）：同进程内 connect(host=...) 打标与默认 connect 互不串、resolve_host
override / follow_agent 显式路由不泄漏、同 session_id 双宿主各读各库。

全部合成夹具；env 与 Path.home / CONFIG_PATH / _LANG / _HOST_OVERRIDE 全部钉死，
不读开发机真实配置与数据（specs/raxbox-foundation.md §3/§4，docs/hosts.md）。
"""
import contextlib
import hashlib
import importlib.util
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
# 直跑脚本形态（python3 tests/xxx.py）下 sys.path[0]=tests/：把仓库根放进 path，
# zusage 内部的可选 import（wb_usage/usage_stats）才与 -m unittest / discover 形态同源。
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = _load("cross_host_zusage", ROOT / "zusage.py")
usage_stats = _load("cross_host_usage_stats", ROOT / "usage_stats.py")

# model_usage 全量 22 列（与 tests/test_statusbar_rate.py 的 SCHEMA 同源）
ZCODE_SCHEMA = """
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

# 隔离 env：任一存在都会把查询引到开发机真实数据源
_ISOLATED_ENV_KEYS = ("ZUSAGE_HOST", "ZUSAGE_WORKBUDDY_DB", "WORKBUDDY_HOME", "ZUSAGE_AGENT",
                      "ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB", "ZCODE_DATA_BASE_DIR",
                      "CODEBUDDY_PLUGIN_ROOT", "ZCODE_PLUGIN_ROOT",
                      "ZCODE_DESKTOP_HOME_DIR", "ZUSAGE_REMOTE_CHILD",
                      "PYTHONPATH", "PYTHONHOME")

# 钉死的判定日（_day_start 打桩目标）：夹具时间戳全部落在这一天内，与墙钟无关
PINNED_DAY = datetime(2026, 6, 15)


def isolate_env(test):
    """弹出会改写数据源/宿主判定的 env 键（保存/恢复，不删进程级变量）。"""
    patcher = mock.patch.dict(os.environ, {}, clear=False)
    patcher.start()
    test.addCleanup(patcher.stop)
    for name in _ISOLATED_ENV_KEYS:
        if name in os.environ:
            saved = os.environ.pop(name)
            test.addCleanup(os.environ.__setitem__, name, saved)


class BaseHostTestCase(unittest.TestCase):
    """公共隔离层：env 弹出 + Path.home / CONFIG_PATH 重定向 + 全局态复位。"""

    def setUp(self):
        isolate_env(self)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.tmp_path = Path(self.tmp.name)
        # host_config 的第二跳（标准数据目录 config.json）一并隔离，防开发机真实配置泄漏
        home_patcher = mock.patch.object(zusage.Path, "home", return_value=self.tmp_path)
        home_patcher.start()
        self.addCleanup(home_patcher.stop)
        cfg_patcher = mock.patch.object(zusage, "CONFIG_PATH", self.tmp_path / "absent-config.json")
        cfg_patcher.start()
        self.addCleanup(cfg_patcher.stop)
        self.addCleanup(zusage.set_host, None)          # 清 _HOST_OVERRIDE
        lang_patcher = mock.patch.object(zusage, "_LANG", "zh")
        lang_patcher.start()
        self.addCleanup(lang_patcher.stop)
        agg_patcher = mock.patch.object(zusage, "_AGG_CACHE", {})
        agg_patcher.start()
        self.addCleanup(agg_patcher.stop)
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
        self.addCleanup(lambda: zusage._COVERS_CACHE.update(ts=0.0, set=frozenset()))
        zusage._INCR_STATES.clear()
        self.addCleanup(zusage._INCR_STATES.clear)
        if zusage._wb_usage is not None:
            zusage._wb_usage.cache_clear()
        self.day_ms = zusage._epoch_ms(PINNED_DAY)
        day_patcher = mock.patch.object(zusage, "_day_start", return_value=PINNED_DAY)
        day_patcher.start()
        self.addCleanup(day_patcher.stop)

    # ---- ZCode 夹具 ----
    def build_zcode_db(self, name="zcode-fixture.sqlite", sessions=(("s", "贯通会话"),)):
        path = self.tmp_path / name
        con = sqlite3.connect(str(path))
        con.row_factory = sqlite3.Row
        con.executescript(ZCODE_SCHEMA)
        for sid, title in sessions:
            con.execute("insert into session (id, title, time_created, directory) values (?,?,?,?)",
                        (sid, title, self.day_ms - 1000, "/w/alpha"))
        con.commit()
        con.close()
        return path

    def zcode_row(self, con, rid, sid, turn, src, model, status, start, ft, ct, out,
                  reasoning=0, provider="account:test", inp=10):
        con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (rid, sid, turn, src, "", provider, model, status, start, ft, ct, ct - start,
             (ct - ft) if ft else None, inp, out, reasoning, 0, 0, out + inp, 0, 0, 0))

    # ---- WorkBuddy 夹具 ----
    def build_wb_fixture(self, name="workbuddy.db"):
        """两个会话：wb-live（working，今日）+ wb-done（completed，2 天前）。
        wb-live 的正文含三次模型调用：两次有效窗口 + 一次 <200ms 碎段（近似速度口径的锚）。"""
        db_path = self.tmp_path / name
        now = zusage._epoch_ms(PINNED_DAY) + 4 * 3600_000   # 钉死日内，active 判定不参与断言
        t0 = self.day_ms + 3_600_000
        con = sqlite3.connect(str(db_path))
        con.executescript(WB_SCHEMA)
        con.executemany(
            "insert into sessions (id, cwd, user_id, title, custom_title, status, created_at,"
            " updated_at, last_activity_at, deleted_at, is_playground, is_background_automation,"
            " model, context_window) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [
                ("wb-live", "D:/work/alpha", "u1", "贯通会话", None, "working",
                 t0, t0 + 13000, t0 + 13000, None, 0, None, "deepseek-v4.1-flash", 1000000),
                ("wb-done", "D:/work/beta", "u1", "已完成", "自定义标题", "completed",
                 now - 3 * 86400_000, now - 2 * 86400_000, now - 2 * 86400_000, None, 0, None,
                 "deepseek-v4-pro", 300000),
            ])
        con.executemany(
            "insert into session_usage (session_id, used, size, updated_at, credit_json)"
            " values (?,?,?,?,?)",
            [
                ("wb-live", 83004, 1000000, t0 + 13000,
                 json.dumps({"01a1a635": 2.5, "x": "n/a"})),
                ("wb-done", 44583, 0, now - 2 * 86400_000, json.dumps({"01a19ce": 0.72})),
            ])
        con.commit()
        con.close()
        self.write_wb_transcript("wb-live", t0)
        return db_path

    def write_wb_transcript(self, sid, t0):
        """近似速度口径夹具（docs/hosts.md §4）：窗口=响应记录时间−触发者（用户消息/工具结果）时间。
        r1: 用户消息 T0 → 响应 T0+2000（窗口 2000ms）；r2: 工具结果 T0+5000 → 响应 T0+9000
        （工具执行 2000→5000 不计入）；r3: 窗口 100ms < 200ms → 无效样本。"""
        proj = self.tmp_path / "projects" / "d-work-alpha"
        proj.mkdir(parents=True, exist_ok=True)
        usage1 = {"prompt_tokens": 1000, "completion_tokens": 200, "total_tokens": 1200,
                  "completion_tokens_details": {"reasoning_tokens": 10},
                  "prompt_tokens_details": {"cached_tokens": 800}, "credit": 0.1}
        usage2 = {"prompt_tokens": 500, "completion_tokens": 120, "total_tokens": 620,
                  "completion_tokens_details": {"reasoning_tokens": 0},
                  "prompt_tokens_details": {"cached_tokens": 0}, "credit": 0.1}
        usage3 = {"prompt_tokens": 300, "completion_tokens": 40, "total_tokens": 340,
                  "completion_tokens_details": {"reasoning_tokens": 0},
                  "prompt_tokens_details": {"cached_tokens": 0}, "credit": 0.05}

        def call(ts, req, raw):
            return {"id": f"call-{req}", "type": "function_call", "timestamp": ts,
                    "sessionId": sid, "cwd": "D:/work/alpha", "callId": f"c-{req}",
                    "name": "Bash",
                    "providerData": {"conversationRequestId": req, "stepSeq": 1,
                                     "model": "deepseek-v4.1-flash", "agent": "cli",
                                     "rawUsage": raw}}

        rows = [
            {"id": "m0", "type": "message", "role": "user", "timestamp": t0,
             "sessionId": sid, "cwd": "D:/work/alpha"},
            call(t0 + 2000, "req-1", usage1),
            {"id": "res-1", "type": "function_call_result", "timestamp": t0 + 5000,
             "sessionId": sid, "cwd": "D:/work/alpha", "callId": "c-req-1",
             "name": "Bash", "status": "completed"},
            call(t0 + 9000, "req-2", usage2),
            {"id": "res-2", "type": "function_call_result", "timestamp": t0 + 9100,
             "sessionId": sid, "cwd": "D:/work/alpha", "callId": "c-req-2",
             "name": "Bash", "status": "completed"},
            call(t0 + 9200, "req-3", usage3),
            {"id": "m1", "type": "message", "role": "user", "timestamp": t0 + 12000,
             "sessionId": sid, "cwd": "D:/work/alpha"},
        ]
        (proj / f"{sid}.jsonl").write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8")


class I01ZcodeSnapshotContractTests(BaseHostTestCase):
    """I01：ZCode 库 → 新契约/旧出口对账（真实生产查询路由 + 只读证明）。"""

    def setUp(self):
        super().setUp()
        self.db = self.build_zcode_db()
        db_patcher = mock.patch.object(zusage, "DB_PATH", self.db)
        db_patcher.start()
        self.addCleanup(db_patcher.stop)
        host_patcher = mock.patch.object(zusage, "_HOST_OVERRIDE", "zcode")
        host_patcher.start()
        self.addCleanup(host_patcher.stop)
        remote_patcher = mock.patch.object(zusage, "_remote_setup", return_value=None)
        remote_patcher.start()
        self.addCleanup(remote_patcher.stop)
        con = sqlite3.connect(str(self.db))
        con.row_factory = sqlite3.Row
        base = self.day_ms + 3_600_000
        # 轮 t1：有效段 1000tok/5000ms=200 t/s。
        # 轮 t2（最新）：r2 上报思考（started 窗口 8000ms → 30 t/s）、r3 缺首字（2026-12-18
        # 起回退 started 窗自评 11tok/2000ms=5.5 t/s，不再 unrated）、
        # r4 failed（聚合必剔除）、r5 compact 辅助源（不进速度分母）。
        self.zcode_row(con, "r1", "s", "t1", "main_turn", "GLM-5.3", "completed",
                       base, base + 2000, base + 7000, 1000)
        self.zcode_row(con, "r2", "s", "t2", "main_turn", "claude-opus-5-5", "completed",
                       base + 10_000, base + 12_000, base + 18_000, 240, reasoning=100)
        self.zcode_row(con, "r3", "s", "t2", "main_turn", "GLM-5.3", "completed",
                       base + 20_000, None, base + 22_000, 11)
        self.zcode_row(con, "r4", "s", "t2", "main_turn", "GLM-5.3", "failed",
                       base + 30_000, base + 31_000, base + 32_000, 999)
        self.zcode_row(con, "r5", "s", "t3", "compact", "GLM-5.3", "completed",
                       base + 40_000, base + 41_000, base + 42_000, 9999)
        con.execute("insert into tool_usage values ('s', 'Read', 'completed', 12)")
        con.commit()
        con.close()

    def _snapshot_readonly(self):
        digest0 = hashlib.sha256(self.db.read_bytes()).hexdigest()
        mtime0 = self.db.stat().st_mtime_ns
        snap = zusage.snapshot(force_sid="s")
        # 只读证明：文件字节与 mtime 在整条快照链前后均不变
        self.assertEqual(hashlib.sha256(self.db.read_bytes()).hexdigest(), digest0)
        self.assertEqual(self.db.stat().st_mtime_ns, mtime0)
        return snap

    def test_i01_snapshot_reconciles_with_request_stats(self):
        snap = self._snapshot_readonly()
        self.assertEqual(snap["host"], "zcode")
        self.assertEqual(snap["known_sids"], ["s"])
        self.assertEqual(snap["not_local"], [])
        # 帧路由自真实文件库（生产 connect/_scan_session_ids 未打桩）
        self.assertEqual(snap["provider_fallback"], "account:test")

        con = sqlite3.connect(str(self.db))
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        covers = usage_stats.query_first_token_covers(con)
        rows = con.execute(
            """select * from model_usage where session_id='s' and status='completed'
                 and (query_source is null or query_source='main_turn')
               order by completed_at""").fetchall()
        self.assertEqual(len(rows), 3)   # r4 failed / r5 辅助源不进速率聚合
        stats = [usage_stats.request_stats(r, covers) for r in rows]

        # 会话均/今日均 = Σ ratedOutput ÷ Σ 有效 genMs（request_stats 逐行产出对账）
        rated = sum(s["ratedOutput"] for s in stats)
        gen = sum(s["genMs"] for s in stats
                  if s["genMs"] is not None
                  and usage_stats.MIN_GEN_MS <= s["genMs"] < usage_stats.MAX_GEN_MS)
        # 2026-12-18 起 r3 缺首字回退 started 窗（22000−20000=2000ms）可评：
        # rated = 1000+240+11 = 1251，gen = 5000+8000+2000 = 15000
        self.assertEqual((rated, gen), (1251, 15000))
        expected = round(rated / (gen / 1000), 1)
        self.assertEqual(snap["session"]["avg_tps"], expected)
        self.assertEqual(snap["session"]["avg_tps"], 83.4)   # 1251 ÷ 15s
        self.assertEqual(snap["today"]["avg_tps"], expected)

        # last.tps = 最新有效样本（request_stats 的 tokPerSec）；r3 自评 5.5 排最前
        valid = [s for s in sorted(stats, key=lambda s: s["completedAt"], reverse=True)
                 if s["tokPerSec"] is not None]
        self.assertEqual(len(valid), 3)   # r1/r2/r3 全部可评（2026-12-18 前缺首字段曾无窗被跳过）
        self.assertEqual(snap["last"]["tps"], valid[0]["tokPerSec"])
        self.assertEqual(snap["last"]["tps"], 5.5)

        # 最后一轮（最新完成行的 turn_id）同口径：snapshot last_turn ↔ request_stats 聚合
        last_turn_id = rows[-1]["turn_id"]
        turn_rows = [r for r in rows if r["turn_id"] == last_turn_id]
        turn_stats = [usage_stats.request_stats(r, covers) for r in turn_rows]
        turn = snap["last_turn"]
        self.assertEqual(turn["rated_output"], sum(s["ratedOutput"] for s in turn_stats))
        self.assertEqual(turn["unrated_output"], sum(s["unratedOutput"] for s in turn_stats))
        turn_gen = sum(s["genMs"] for s in turn_stats
                       if s["genMs"] is not None
                       and usage_stats.MIN_GEN_MS <= s["genMs"] < usage_stats.MAX_GEN_MS)
        self.assertEqual(turn["gen_ms"], turn_gen)
        self.assertEqual(turn["tps"], round(sum(s["ratedOutput"] for s in turn_stats)
                                            / (turn_gen / 1000), 1))
        # t2 = r2+r3：rated_output = 240+11 = 251、unrated 0；gen = 8000+2000 = 10000
        # → 251tok/10s = 25.1（2026-12-18 前 r3 无窗：unrated_output 11、gen 8000、30.0）
        self.assertEqual((turn["tps"], turn["rated_output"], turn["unrated_output"],
                          turn["gen_ms"]), (25.1, 251, 0, 10000))

    def test_i01_today_totals_reconcile_with_completed_rows_sql(self):
        """today 出口 = 完成行 SQL 聚合（含辅助源计数、failed 剔除），帧与直查对账。"""
        snap = self._snapshot_readonly()
        today = snap["today"]
        self.assertEqual(today["requests"], 4)      # r1/r2/r3/r5（failed 剔除）
        self.assertEqual(today["input"], 40)
        self.assertEqual(today["output"], 1000 + 240 + 11 + 9999)
        self.assertEqual(today["turns"], 3)          # t1/t2/t3（distinct turn_id）
        self.assertEqual(today["sessions"], 1)
        con = sqlite3.connect(str(self.db))
        self.addCleanup(con.close)
        direct = con.execute(
            """select count(*), coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                      coalesce(sum(computed_total_tokens),0), count(distinct turn_id)
                 from model_usage where status='completed' and completed_at between ? and ?""",
            (self.day_ms, self.day_ms + 86_400_000)).fetchone()
        self.assertEqual((today["requests"], today["input"], today["output"],
                          today["total"], today["turns"]), tuple(direct))
        # 会话行聚合同样只数完成行；工具明细来自 tool_usage 表按工具分组
        self.assertEqual(snap["session"]["requests"], 4)
        self.assertEqual(snap["session"]["output"], 11250)
        self.assertEqual(snap["session"]["tools"]["total"], 1)
        self.assertEqual(snap["session"]["tools"]["list"],
                         [{"name": "Read", "count": 1, "duration_ms": 12, "errors": 0}])

    def test_i01_force_sid_full_snapshot_carries_request_row(self):
        """force 会话恒完整快照：last 段携带模型/耗时/起止（与 request_stats 字段同源）。
        last 行=r3（最新完成 main_turn）；2026-12-18 起缺首字回退 started 窗自评
        11tok/2000ms=5.5 t/s（2026-12-18～12-21 曾判不可评、回退 r2 的 30.0）。"""
        snap = self._snapshot_readonly()
        last = snap["last"]
        con = sqlite3.connect(str(self.db))
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        r3 = con.execute("select * from model_usage where id='r3'").fetchone()
        stats = usage_stats.request_stats(r3, usage_stats.query_first_token_covers(con))
        self.assertEqual(last["model"], r3["model_id"])
        self.assertEqual(last["tps"], stats["tokPerSec"])
        self.assertEqual((last["startedAt"], last["endedAt"]),
                         (r3["started_at"], r3["completed_at"]))
        rec = {row["sid"]: row for row in snap["recent"]}
        self.assertIn("s", rec)
        self.assertTrue(rec["s"]["tools"]["list"])   # force 恒完整，轻量瘦身不适用于 force


class I02WorkbuddySnapshotContractTests(BaseHostTestCase):
    """I02：WB SQLite+正文 → 同契约帧（近似速度口径、无子代理维度按实现锁定）。"""

    def setUp(self):
        super().setUp()
        self.wb_db = self.build_wb_fixture()
        env = mock.patch.dict(os.environ, {"ZUSAGE_WORKBUDDY_DB": str(self.wb_db),
                                           "WORKBUDDY_HOME": str(self.tmp_path)})
        env.start()
        self.addCleanup(env.stop)
        host_patcher = mock.patch.object(zusage, "_HOST_OVERRIDE", "workbuddy")
        host_patcher.start()
        self.addCleanup(host_patcher.stop)
        load_patcher = mock.patch.object(zusage, "load_config",
                                         return_value={"context_window": 128000})
        load_patcher.start()
        self.addCleanup(load_patcher.stop)
        if zusage._pricing is not None:
            real_configure = zusage._pricing.configure
            pricing = mock.patch.object(
                zusage._pricing, "configure",
                lambda *a, **k: real_configure({}, config_dir=self.tmp_path))
            pricing.start()
            self.addCleanup(pricing.stop)

    def test_i02_snapshot_dispatches_to_wb_and_carries_frozen_keys(self):
        if zusage._wb_usage is None:
            self.skipTest("wb_usage 模块缺失")
        snap = zusage.snapshot()          # resolve_host=workbuddy → wb_snapshot 分派
        self.assertEqual(snap["host"], "workbuddy")
        for key in ("host", "caps", "local_error", "session", "last_turn", "last", "today",
                    "project", "remote_today", "remote_error", "remote_errors",
                    "remote_targets", "not_local", "provider_fallback", "scnet_estimate",
                    "db_path", "fx", "remote_enabled", "known_sids", "context_window",
                    "context_auto", "code", "ctx_exc", "tools", "recent"):
            self.assertIn(key, snap)
        self.assertEqual(snap["provider_fallback"], "")   # WB 帧对齐补空串
        self.assertIsNone(snap["scnet_estimate"])
        self.assertEqual(snap["remote_targets"], [])
        self.assertEqual(snap["db_path"], str(self.wb_db))
        base = snap["session"]
        self.assertEqual(base["sid"], "wb-live")
        self.assertEqual(base["ctx"], 83004)              # session_usage.used
        self.assertEqual(base["context_window"], 1000000)
        self.assertFalse(base["context_auto"])            # size 命中=权威窗口
        done = next(r for r in snap["recent"] if r["sid"] == "wb-done")
        self.assertEqual(done["context_window"], 300000)  # size=0 → sessions.context_window
        self.assertTrue(done["context_auto"])
        self.assertEqual(snap["today"]["sessions"], 1)    # wb-done 在 2 天前，不进今日
        self.assertEqual(snap["today"]["new_sessions"], 1)

    def test_i02_request_level_fields_reconcile_with_transcript(self):
        if zusage._wb_usage is None:
            self.skipTest("wb_usage 模块缺失")
        snap = zusage.snapshot()
        base = snap["session"]
        # 正文逐请求口径覆盖会话级兜底：3 次调用、2 轮、tokens 合计与 rawUsage 对账
        self.assertEqual(base["turns"], 2)
        self.assertEqual(base["requests"], 3)
        self.assertEqual(base["input"], 1800)             # 1000+500+300
        self.assertEqual(base["output"], 360)             # 200+120+40
        self.assertEqual(base["total"], 2160)
        self.assertEqual(base["cache_read"], 800)
        self.assertAlmostEqual(base["credits"], 0.25, places=4)   # 正文 credit 合计
        self.assertEqual(base["credit_entries"], 1)       # credit_json 数值条目数（"n/a" 已跳过）
        self.assertEqual(base["tool_calls"], 3)           # tool_calls 计 function_call 记录数
        self.assertEqual(base["tools"]["total"], 3)
        self.assertEqual(base["tools"]["list"][0]["name"], "Bash")
        self.assertEqual(base["tools"]["list"][0]["count"], 3)
        self.assertEqual(base["tool_errors"], 0)

    def test_i02_approximate_tps_semantics_pinned(self):
        """近似速度口径按实现锁定：窗口=响应−触发者（工具执行不计），<200ms 无效样本不进
        速度表与会话均——工具时间若被计入，req-2 的 tps 会从 30.0 变成 17.1。"""
        if zusage._wb_usage is None:
            self.skipTest("wb_usage 模块缺失")
        snap = zusage.snapshot()
        base = snap["session"]
        self.assertEqual(base["avg_tps"], 53.3)           # (200+120) / (2+4)s，碎段不进分母
        self.assertEqual(base["last"]["tps"], 30.0)       # 最近有效段（summ.last_tps=req-2）
        # 最后一次调用（req-3）窗口 100ms < 200ms：无效样本 → 本轮 tps 0、只计 unrated
        self.assertEqual(base["last_turn"]["tps"], 0)
        self.assertEqual(base["last_turn"]["gen_ms"], 0)
        self.assertEqual(base["last_turn"]["rated_output"], 0)
        self.assertEqual(base["last_turn"]["unrated_output"], 40)
        self.assertEqual(base["last_turn"]["requests"], 1)
        points = base["speed_points"]
        self.assertEqual([p["tps"] for p in points], [100.0, 30.0])   # 碎段（100ms）不进
        self.assertEqual([p["ts"] for p in points],
                         [self.day_ms + 3_600_000 + 2000, self.day_ms + 3_600_000 + 9000])
        self.assertEqual([p["output"] for p in points], [200, 120])
        self.assertEqual(base["speed_segs"], [100.0, 30.0])

    def test_i02_no_subagent_dimension_and_transcript_caps(self):
        """WB 无子代理维度：行级恒 is_sub=False / parent=None，sub 占位全零；
        逐请求能力声明来自 transcript（caps.transcript）。"""
        if zusage._wb_usage is None:
            self.skipTest("wb_usage 模块缺失")
        snap = zusage.snapshot()
        caps = snap["caps"]
        self.assertTrue(caps["tokens"])
        self.assertTrue(caps["tps"])
        self.assertTrue(caps["transcript"])
        self.assertTrue(caps["credits"])
        base = snap["session"]
        self.assertFalse(base["is_sub"])
        self.assertIsNone(base["parent"])
        self.assertEqual(base["sub"]["list"], [])
        self.assertEqual(base["sub"]["rate_avg"], 0)
        for row in snap["recent"]:
            self.assertFalse(row["is_sub"])
            self.assertIsNone(row["parent"])

    def test_i02_today_aggregates_transcripts_across_window(self):
        if zusage._wb_usage is None:
            self.skipTest("wb_usage 模块缺失")
        snap = zusage.snapshot()
        today = snap["today"]
        self.assertEqual(today["requests"], 3)
        self.assertEqual(today["input"], 1800)
        self.assertEqual(today["output"], 360)
        self.assertAlmostEqual(today["credits"], 0.25, places=4)
        self.assertEqual(today["ctx_max"], 83004)
        by_model = today["models"]
        self.assertEqual(len(by_model), 1)
        self.assertEqual(by_model[0]["model"], "deepseek-v4.1-flash")
        self.assertEqual(by_model[0]["total"], 2160)
        project = snap["project"]
        self.assertEqual(project["sessions"], 1)          # 按 cwd 聚合的跨会话项目累计
        self.assertEqual(project["total"], 2160)


class I02FrameParityTests(BaseHostTestCase):
    """wb 帧与 zcode 帧的顶层冻结键集：差集=已知差异（project/db_path vs zcode 无）。"""

    def test_i02_top_level_key_diff_is_exactly_the_known_delta(self):
        zc_db = self.build_zcode_db(name="zc-parity.sqlite")
        env = mock.patch.dict(os.environ, {"ZUSAGE_WORKBUDDY_DB": str(self.build_wb_fixture()),
                                           "WORKBUDDY_HOME": str(self.tmp_path)})
        env.start()
        self.addCleanup(env.stop)
        load_patcher = mock.patch.object(zusage, "load_config",
                                         return_value={"context_window": 128000})
        load_patcher.start()
        self.addCleanup(load_patcher.stop)
        if zusage._pricing is not None:
            real_configure = zusage._pricing.configure
            pricing = mock.patch.object(
                zusage._pricing, "configure",
                lambda *a, **k: real_configure({}, config_dir=self.tmp_path))
            pricing.start()
            self.addCleanup(pricing.stop)

        remote_patcher = mock.patch.object(zusage, "_remote_setup", return_value=None)
        remote_patcher.start()
        self.addCleanup(remote_patcher.stop)
        with mock.patch.object(zusage, "_HOST_OVERRIDE", "zcode"), \
                mock.patch.object(zusage, "DB_PATH", zc_db):
            zc_keys = set(zusage.snapshot(force_sid="s"))
        with mock.patch.object(zusage, "_HOST_OVERRIDE", "workbuddy"):
            wb_keys = set(zusage.snapshot())
        self.assertEqual(wb_keys - zc_keys, {"project", "db_path"},
                         "WB 帧新增键必须登记为已知差异")
        self.assertEqual(zc_keys - wb_keys, set(),
                         "zcode 帧不得有 WB 缺失的顶层键（消费端按同构键集读帧）")


class I03CrossHostIsolationTests(BaseHostTestCase):
    """I03：同进程跨 host/profile 并发隔离——连接标记、显式路由、同 sid 分库分派。"""

    def setUp(self):
        super().setUp()
        self.zc_db = self.build_zcode_db(name="i03-zcode.sqlite",
                                         sessions=(("shared-sess", "zcode 侧"),))
        con = sqlite3.connect(str(self.zc_db))
        con.row_factory = sqlite3.Row
        base = self.day_ms + 3_600_000
        self.zcode_row(con, "shared-r1", "shared-sess", "t1", "main_turn", "GLM-5.3",
                       "completed", base, base + 1000, base + 6000, 777)
        con.commit()
        con.close()
        self.wb_db = self.tmp_path / "i03-workbuddy.db"
        now = self.day_ms + 4 * 3600_000
        con = sqlite3.connect(str(self.wb_db))
        con.executescript(WB_SCHEMA)
        con.execute(
            "insert into sessions (id, cwd, user_id, title, custom_title, status, created_at,"
            " updated_at, last_activity_at, deleted_at, is_playground, is_background_automation,"
            " model, context_window) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ("shared-sess", "/w/shared", "u1", "wb 侧同名会话", None, "working",
             self.day_ms + 1000, now, now, None, 0, None, "deepseek-v4.1-flash", 200000))
        con.execute("insert into session_usage values ('shared-sess', 4321, 200000, ?, NULL)",
                    (now,))
        con.commit()
        con.close()
        db_patcher = mock.patch.object(zusage, "DB_PATH", self.zc_db)
        db_patcher.start()
        self.addCleanup(db_patcher.stop)
        load_patcher = mock.patch.object(zusage, "load_config",
                                         return_value={"context_window": 128000})
        load_patcher.start()
        self.addCleanup(load_patcher.stop)
        if zusage._pricing is not None:
            real_configure = zusage._pricing.configure
            pricing = mock.patch.object(
                zusage._pricing, "configure",
                lambda *a, **k: real_configure({}, config_dir=self.tmp_path))
            pricing.start()
            self.addCleanup(pricing.stop)

    def test_i03_connect_marks_survive_interleaving(self):
        env = mock.patch.dict(os.environ, {"ZUSAGE_WORKBUDDY_DB": str(self.wb_db)})
        env.start()
        self.addCleanup(env.stop)
        # 交错开连接：标记跟着连接走，不按全局判定张冠李戴
        con_wb1 = zusage.connect("workbuddy")
        con_zc1 = zusage.connect()
        con_wb2 = zusage.connect("wb")          # 别名
        con_zc2 = zusage.connect()
        try:
            self.assertEqual(zusage.host_of(con_wb1), "workbuddy")
            self.assertEqual(zusage.host_of(con_zc1), "zcode")
            self.assertEqual(zusage.host_of(con_wb2), "workbuddy")
            self.assertEqual(zusage.host_of(con_zc2), "zcode")
        finally:
            for con in (con_wb1, con_zc1, con_wb2, con_zc2):
                con.close()
        # 反序再来一遍：先 zcode 后 workbuddy
        con_zc = zusage.connect()
        con_wb = zusage.connect("workbuddy")
        try:
            self.assertEqual(zusage.host_of(con_zc), "zcode")
            self.assertEqual(zusage.host_of(con_wb), "workbuddy")
        finally:
            con_zc.close()
            con_wb.close()
        # 各连接读到的确实是各自宿主的库（探测表存在性互斥）
        con_wb = zusage.connect("workbuddy")
        con_zc = zusage.connect()
        try:
            self.assertEqual(con_wb.execute("select count(*) from session_usage").fetchone()[0], 1)
            self.assertEqual(con_zc.execute("select count(*) from model_usage").fetchone()[0], 1)
        finally:
            con_wb.close()
            con_zc.close()

    def test_i03_resolve_host_explicit_routes_do_not_leak(self):
        # override 参数只作用于当次调用，不落进程级覆盖
        self.assertEqual(zusage.resolve_host(override="wb"), "workbuddy")
        self.assertEqual(zusage.resolve_host(), "zcode")
        self.assertEqual(zusage.host_source(), "default")
        self.assertIsNone(zusage._HOST_OVERRIDE)
        # P03 follow_agent 显式路由：False 跳过 agent 跟随，None/True 保留既有语义
        with mock.patch.dict(os.environ, {"ZUSAGE_AGENT": "workbuddy"}):
            self.assertEqual(zusage.resolve_host(follow_agent=False), "zcode")
            self.assertEqual(zusage.resolve_host(follow_agent=None), "workbuddy")
            self.assertEqual(zusage.resolve_host(), "workbuddy")
            self.assertEqual(zusage.host_source(follow_agent=False), "default")
            self.assertEqual(zusage.host_source(), "agent")
            self.assertEqual(zusage.host_source(override="wb"), "cli")
        # env 弹出后回到默认，无残留
        self.assertEqual(zusage.resolve_host(), "zcode")
        self.assertIsNone(zusage._HOST_OVERRIDE)

    def _wb_env(self):
        return {"ZUSAGE_WORKBUDDY_DB": str(self.wb_db), "WORKBUDDY_HOME": str(self.tmp_path)}

    def test_i03_same_session_id_reads_own_host_store(self):
        """同 session_id 在两宿主夹具中都存在：snapshot 按 host 分派各读各库，不串线。"""
        with mock.patch.object(zusage, "_HOST_OVERRIDE", "zcode"), \
                mock.patch.object(zusage, "_remote_setup", return_value=None):
            zc_snap = zusage.snapshot(force_sid="shared-sess")
        with mock.patch.object(zusage, "_HOST_OVERRIDE", "workbuddy"), \
                mock.patch.dict(os.environ, self._wb_env()):
            wb_snap = zusage.snapshot(force_sid="shared-sess")
        self.assertEqual(zc_snap["host"], "zcode")
        self.assertEqual(wb_snap["host"], "workbuddy")
        zc_row = zc_snap["session"]
        wb_row = wb_snap["session"]
        self.assertEqual(zc_row["sid"], "shared-sess")
        self.assertEqual(wb_row["sid"], "shared-sess")
        # 各读各库：zcode 读到 model_usage 行，wb 读到 session_usage 行
        self.assertEqual(zc_row["output"], 777)
        self.assertEqual(zc_row["requests"], 1)
        self.assertEqual(wb_row["cwd"], "/w/shared")          # cwd 是 wb 行特有键
        self.assertNotIn("cwd", zc_row)
        self.assertEqual(wb_row["ctx"], 4321)
        self.assertEqual(wb_row["context_window"], 200000)
        self.assertEqual(zc_row["ctx"], 10)     # zcode ctx=最近一次请求输入（zcode 库自己的数）
        self.assertNotEqual(zc_row["ctx"], wb_row["ctx"])
        # 无正文 → wb 行 token 恒 0，不借 zcode 库的用量冒充
        self.assertEqual(wb_row["output"], 0)
        self.assertEqual(wb_row["input"], 0)
        self.assertEqual(zc_snap["known_sids"], ["shared-sess"])
        self.assertEqual(wb_snap["known_sids"], ["shared-sess"])
        self.assertEqual(zc_snap["not_local"], [])
        self.assertEqual(wb_snap["not_local"], [])


if __name__ == "__main__":
    unittest.main()
