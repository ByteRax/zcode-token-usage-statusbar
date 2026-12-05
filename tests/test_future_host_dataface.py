# -*- coding: utf-8 -*-
"""P08 预研宿主数据面 synthetic 契约测试（N03/N04）。

**这些是 synthetic 契约，不是适配完成**：截至本提交，三个预研宿主
（MiniMax Code / Kimi Code / DeepSeek Harness）均无真实 usage 数据面在本机
验证——MiniMax 与 Kimi 未安装；DeepSeek Harness 虽有实机会话，但样本不含
任何 usage/assistant 记录、且会话文件为 zstd 压缩（Python 3.8 标准库不可
读，接入 blocker）。本文件锁的是**解析器纯函数的投影与降级契约**：口径换
算、NULL 不造 0、schema 漂移容忍、未知事件跳过、blocker 结构化。真实宿主
支持必须在实机 DB/事件流上逐列/逐事件复核后另行交付（spec 预研节与外部
台账 evidence/P08/ 记录调查快照与 blocker 清单）。

夹具全部为内存构造（含 ``:memory:`` SQLite），零产品代码触碰、零真实用户
数据读取、零网络。解析器经 spec loader 独立加载（与 tests/hosts/fake_host.py
同款手法，模块间不互 import）。
"""

import importlib.util
import json
import os
import sqlite3
import unittest

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _load_host_module(filename):
    path = os.path.join(_ROOT, "tests", "hosts", filename)
    spec = importlib.util.spec_from_file_location(
        "zusage_p08_%s" % filename.replace(".", "_").replace("-", "_"), path
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


dsh = _load_host_module("dsh_dataface.py")
minimax = _load_host_module("minimax_dataface.py")


def _dsh_event(etype, **extra):
    ev = {"type": etype, "time": 1767500000000, "seq": 1, "turn": 1, "step": 1}
    ev.update(extra)
    return json.dumps(ev, ensure_ascii=False)


class DshProjectionTests(unittest.TestCase):
    """dsh JSONL 事件流 → 投影行的契约（synthetic 事件流，形态依据公开
    schema 调查快照；真实 usage 记录未在本机样本出现——见文件 docstring）。"""

    def test_projection_from_synthetic_event_stream(self):
        lines = [
            _dsh_event("session", version="V4", id="sess-1", cwd="/w"),
            _dsh_event("permission/preset", preset="default"),
            # 归属事件（latest-wins）：出现于 usage 之前
            _dsh_event("model/selection", model="deepseek-v4",
                       provider="deepseek-official", seq=2),
            # assistant/message 携带 usage（optional 字段在场的形态）
            _dsh_event("assistant/message",
                       message={"usage": {"inputTokens": 100, "outputTokens": 20,
                                          "cacheReadTokens": 50,
                                          "reasoningTokens": 8}},
                       time=1767500001000, seq=3, turn=2),
            # 专用 usage 记录（usage 必填形态）
            _dsh_event("usage", usage={"inputTokens": 7, "outputTokens": 3},
                       time=1767500002000, seq=4, turn=3),
            # 已知但无关事件：跳过不产行
            _dsh_event("tool/call", callId="c1", seq=5),
            # 未知事件：跳过并计数
            _dsh_event("synthetic/future-thing", seq=6),
        ]
        rows, meta = dsh.parse_dsh_session_events(lines)
        self.assertEqual(meta["version"], "V4")
        self.assertEqual(len(rows), 2)
        first = rows[0]
        for key in dsh.PROJECTION_KEYS:
            self.assertIn(key, first)
        self.assertEqual(first["model"], "deepseek-v4")
        self.assertEqual(first["provider_id"], "deepseek-official")
        self.assertEqual(first["input_tokens"], 100)
        self.assertEqual(first["output_tokens"], 20)
        self.assertEqual(first["cache_read_tokens"], 50)
        self.assertEqual(first["reasoning_tokens"], 8)
        # 归属 latest-wins：第二个 usage 仍绑同一 selection
        self.assertEqual(rows[1]["model"], "deepseek-v4")
        self.assertEqual(rows[1]["input_tokens"], 7)
        self.assertEqual([r["seq"] for r in rows], [3, 4])
        self.assertEqual(meta["unknown"], 1)
        # skipped_no_usage 按事件计（permission/preset、tool/call 与未知事件
        # 均无 usage；与 known/unknown 是两个维度，允许重叠）
        self.assertEqual(meta["skipped_no_usage"], 3)

    def test_missing_usage_never_fabricates_row_or_zero(self):
        lines = [
            _dsh_event("session", version="V4"),
            _dsh_event("model/selection", model="m1", seq=2),
            # usage 为 optional：缺席事件绝不产生 0 值行
            _dsh_event("assistant/message", message={"role": "assistant"}, seq=3),
        ]
        rows, meta = dsh.parse_dsh_session_events(lines)
        self.assertEqual(rows, [])
        self.assertEqual(meta["skipped_no_usage"], 1)

    def test_unregistered_host_style_missing_selection_leaves_none(self):
        # 归属缺失：model/provider 保持 None（fail-closed，不猜）
        lines = [_dsh_event("usage", usage={"inputTokens": 5, "outputTokens": 1})]
        rows, _ = dsh.parse_dsh_session_events(lines)
        self.assertIsNone(rows[0]["model"])
        self.assertIsNone(rows[0]["provider_id"])

    def test_unparsable_lines_counted_not_fatal(self):
        rows, meta = dsh.parse_dsh_session_events(
            ["not json", _dsh_event("usage", usage={"inputTokens": 1, "outputTokens": 1})]
        )
        self.assertEqual(len(rows), 1)
        self.assertEqual(meta["unparsable"], 1)

    def test_latest_wins_rebinds_after_new_selection(self):
        # 契约：第二个 model/selection 出现后，其后 usage 绑新归属
        # （latest-wins）——first-wins 变异在此必红。
        lines = [
            _dsh_event("session", version="V4"),
            _dsh_event("model/selection", model="m-old", provider="p1", seq=2),
            _dsh_event("usage", usage={"inputTokens": 1, "outputTokens": 1},
                       time=1767500001000, seq=3),
            _dsh_event("model/selection", model="m-new", provider="p2", seq=4),
            _dsh_event("usage", usage={"inputTokens": 2, "outputTokens": 2},
                       time=1767500002000, seq=5),
        ]
        rows, _ = dsh.parse_dsh_session_events(lines)
        self.assertEqual(rows[0]["model"], "m-old")
        self.assertEqual(rows[0]["provider_id"], "p1")
        self.assertEqual(rows[1]["model"], "m-new")
        self.assertEqual(rows[1]["provider_id"], "p2")

    def test_out_of_order_seq_is_sorted_and_none_seq_sinks(self):
        # 契约：输出按 seq 升序（乱序输入真重排）；None seq 落尾且多个
        # None 互不比较（不抛 TypeError）。
        lines = [
            _dsh_event("usage", usage={"inputTokens": 2, "outputTokens": 1}, seq=4),
            _dsh_event("usage", usage={"inputTokens": 1, "outputTokens": 1}, seq=3),
            # 显式 None：验证 None seq 落尾且多行互不比较（_dsh_event 缺省
            # seq=1，不能代表缺席形态）
            _dsh_event("usage", usage={"inputTokens": 3, "outputTokens": 1},
                       seq=None),
        ]
        rows, _ = dsh.parse_dsh_session_events(lines)
        self.assertEqual([r["seq"] for r in rows], [3, 4, None])
        self.assertEqual(rows[0]["input_tokens"], 1)

    def test_usage_non_dict_shape_skips_like_missing(self):
        # usage 字段存在但形态损坏（非 dict）→ 与缺 usage 同语义：跳过、
        # 不产行、不抛。
        lines = [
            _dsh_event("usage", usage="corrupted", seq=2),
            _dsh_event("assistant/message", message={"usage": 42}, seq=3),
        ]
        rows, meta = dsh.parse_dsh_session_events(lines)
        self.assertEqual(rows, [])
        self.assertEqual(meta["skipped_no_usage"], 2)

    def test_known_event_types_ratchet_is_exact_set(self):
        # 登记表精确冻结：缩编（删已知类型）或扩编（加未实证类型）都须
        # 显式更新本断言——防夹具/登记表静默漂移出证据面。
        self.assertEqual(
            dsh.KNOWN_DSH_EVENT_TYPES,
            {"session", "assistant/message", "usage", "model/selection",
             "tool/call", "tool/result", "compaction/summary",
             "permission/preset", "sandbox/mode", "approval/policy"},
        )

    def test_detector_accepts_raw_bytes_header(self):
        # 字节头形态：zstd magic 嗅探 → 结构化 blocker（真实文件首字节路径）
        ok, info = dsh.detect_dsh_session_file(b"\x28\xb5\x2f\xfd" + b"\x00" * 4)
        self.assertFalse(ok)
        self.assertIn("zstd", info["blocker"])
        # 非 zstd 字节头按 UTF-8 JSON 解析取版本
        ok, info = dsh.detect_dsh_session_file(
            json.dumps({"version": "V4"}).encode("utf-8")
        )
        self.assertTrue(ok)
        self.assertEqual(info["version"], "V4")
        # 损坏字节头 fail-closed 不抛
        ok, info = dsh.detect_dsh_session_file(b"\xff\xfe not json")
        self.assertFalse(ok)

    def test_session_file_detector_zstd_blocker_is_structured(self):
        ok, info = dsh.detect_dsh_session_file({"zstd": True, "format": "v4"})
        self.assertFalse(ok)
        self.assertIn("zstd", info["blocker"])
        # 正常可读头（uncompressed 形态）带版本放行
        ok, info = dsh.detect_dsh_session_file({"version": "V4"})
        self.assertTrue(ok)
        self.assertEqual(info["version"], "V4")
        # 非 dict / 缺版本 fail-closed
        self.assertFalse(dsh.detect_dsh_session_file(None)[0])
        self.assertFalse(dsh.detect_dsh_session_file({})[0])

    def test_fixture_event_types_stay_registered(self):
        # 夹具事件类型不得漂移出登记集合（证据面棘轮：新事件类型须显式登记）
        for etype in ("session", "assistant/message", "usage", "model/selection",
                      "tool/call", "permission/preset", "synthetic/future-thing"):
            self.assertIn(
                etype, dsh.KNOWN_DSH_EVENT_TYPES | {"synthetic/future-thing"}
            )


class _SqliteRowProxy(object):
    """模拟 sqlite3.Row 的最小形态（__getitem__ 按列名取值、缺列 IndexError）。"""

    def __init__(self, cols, values):
        self._data = dict(zip(cols, values))

    def __getitem__(self, name):
        try:
            return self._data[name]
        except KeyError:
            raise IndexError(name)


class MinimaxProjectionTests(unittest.TestCase):
    """MiniMax usage 表行 → 投影行的契约（synthetic DDL 依调查快照；
    实机 0.8.x DB 未复核——见文件 docstring）。"""

    MINIMAX_DDL = (
        "CREATE TABLE local_runtime_token_usage ("
        " id INTEGER PRIMARY KEY AUTOINCREMENT,"
        " session_id TEXT NOT NULL,"
        " agent_name TEXT NOT NULL,"
        " framework_type TEXT NOT NULL,"
        " turn_id TEXT,"
        " model TEXT,"
        " ts INTEGER NOT NULL,"
        " input_tokens INTEGER NOT NULL,"
        " output_tokens INTEGER NOT NULL,"
        " reasoning_tokens INTEGER,"
        " cache_read_tokens INTEGER NOT NULL,"
        " cache_write_tokens INTEGER NOT NULL,"
        " cost_usd REAL,"
        " raw TEXT)"
    )

    def _fetch_row(self, values):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        try:
            conn.execute(self.MINIMAX_DDL)
            conn.execute(
                "INSERT INTO local_runtime_token_usage VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                values,
            )
            return conn.execute(
                "SELECT * FROM local_runtime_token_usage WHERE id=1"
            ).fetchone()
        finally:
            conn.close()

    def test_schema_detect_allows_additive_blocks_missing_core(self):
        cols = set(minimax.MINIMAX_USAGE_REQUIRED_COLUMNS)
        ok, info = minimax.detect_minimax_usage_schema(cols | {"future_col"})
        self.assertTrue(ok)
        self.assertEqual(info["additive_columns"], ["future_col"])
        ok, info = minimax.detect_minimax_usage_schema(cols - {"cache_read_tokens"})
        self.assertFalse(ok)
        self.assertEqual(info["missing"], ["cache_read_tokens"])

    def test_schema_detect_on_full_snapshot_columns(self):
        # 调查快照的完整列集（含 DDL 全列）：核心列齐 → ok；framework_type/
        # raw 是「已知未投影」，不得混入 additive_columns（把已调查列误报
        # 为漂移会稀释 detect 的信号）。
        snapshot_cols = (set(minimax.MINIMAX_USAGE_REQUIRED_COLUMNS)
                         | set(minimax.MINIMAX_USAGE_OPTIONAL_COLUMNS)
                         | set(minimax.MINIMAX_USAGE_KNOWN_UNPROJECTED))
        ok, info = minimax.detect_minimax_usage_schema(snapshot_cols)
        self.assertTrue(ok)
        self.assertEqual(info["additive_columns"], [])
        self.assertEqual(sorted(info["known_unprojected"]),
                         ["framework_type", "raw"])
        self.assertEqual(info["optional_missing"], [])

    def test_projection_merges_cache_read_into_input(self):
        # 口径换算核心：MiniMax input 不含 cache_read → 本插件口径相加，
        # 原始值保留于 source_input_tokens
        row = self._fetch_row(
            (1, "sess-a", "main", "pi", "turn-1", "minimax-m3", 1767500000123,
             100, 20, 8, 50, 4, None, None)
        )
        p = minimax.project_minimax_usage_row(row)
        for key in minimax.PROJECTION_KEYS:
            self.assertIn(key, p)
        self.assertEqual(p["input_tokens"], 150)      # 100 + 50
        self.assertEqual(p["source_input_tokens"], 100)
        self.assertEqual(p["cache_read_tokens"], 50)
        self.assertEqual(p["cache_write_tokens"], 4)
        self.assertEqual(p["output_tokens"], 20)      # 不与 reasoning 叠加
        self.assertEqual(p["reasoning_tokens"], 8)
        self.assertEqual(p["model"], "minimax-m3")
        self.assertEqual(p["session_id"], "sess-a")
        self.assertEqual(p["agent_name"], "main")
        self.assertEqual(p["turn_id"], "turn-1")
        self.assertEqual(p["started_at"], 1767500000123)
        self.assertEqual(p["completed_at"], 1767500000123)
        self.assertEqual(p["rowid"], 1)

    def test_no_ttft_is_none_never_zero(self):
        row = self._fetch_row(
            (1, "s", "a", "pi", None, None, 1767500000123, 10, 2, None, 0, 0, None, None)
        )
        p = minimax.project_minimax_usage_row(row)
        self.assertIsNone(p["first_token_at"])   # 无首字字段，恒 None
        self.assertIsNone(p["model"])            # NULL 保持 None
        self.assertIsNone(p["turn_id"])
        self.assertIsNone(p["cost_usd"])
        self.assertIsNone(p["reasoning_tokens"])
        # cache_read 为 0（真实值）时相加无碍：input=10+0
        self.assertEqual(p["input_tokens"], 10)

    def test_missing_optional_column_degrades_to_none(self):
        # schema 漂移容忍：缺 optional 列（如老版本无 reasoning_tokens）不炸
        proxy = _SqliteRowProxy(
            ["id", "session_id", "agent_name", "ts", "input_tokens",
             "output_tokens", "cache_read_tokens", "cache_write_tokens"],
            (9, "s", "a", 5, 10, 2, 3, 1),
        )
        p = minimax.project_minimax_usage_row(proxy)
        self.assertEqual(p["input_tokens"], 13)
        self.assertIsNone(p["reasoning_tokens"])
        self.assertIsNone(p["turn_id"])
        self.assertIsNone(p["model"])

    def test_cost_usd_present_when_reported(self):
        row = self._fetch_row(
            (1, "s", "a", "pi", "t", "m", 1767500000123, 10, 2, None, 0, 0,
             0.0123, None)
        )
        self.assertEqual(minimax.project_minimax_usage_row(row)["cost_usd"], 0.0123)

    def test_raw_parse_degrades_quietly(self):
        self.assertIsNone(minimax.parse_minimax_cost_raw(None))
        self.assertIsNone(minimax.parse_minimax_cost_raw(""))
        self.assertIsNone(minimax.parse_minimax_cost_raw("{broken"))
        self.assertIsNone(minimax.parse_minimax_cost_raw("[1,2]"))
        self.assertEqual(
            minimax.parse_minimax_cost_raw('{"input": 1}'), {"input": 1}
        )


class CrossParserAlignmentTests(unittest.TestCase):
    """两解析器投影键的语义对齐棘轮（模块不互 import，由测试锁一致）。"""

    def test_shared_core_keys_and_registered_sizes(self):
        shared = set(dsh.PROJECTION_KEYS) & set(minimax.PROJECTION_KEYS)
        for key in ("model", "input_tokens", "output_tokens",
                    "cache_read_tokens", "started_at", "completed_at", "turn_id"):
            self.assertIn(key, shared)
        # 键集登记棘轮：增删投影键须显式更新（防止口径静默漂移）
        self.assertEqual(len(dsh.PROJECTION_KEYS), 11)
        self.assertEqual(len(minimax.PROJECTION_KEYS), 16)


if __name__ == "__main__":
    unittest.main()
