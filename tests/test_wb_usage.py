# -*- coding: utf-8 -*-
"""WorkBuddy 正文用量解析回归（wb_usage.py）。

夹具直接用官方格式的最小 JSONL：session-meta / user message / function_call(带 rawUsage)
/ function_call_result / ai-title。锁住「同一 request+step 只算一次」「工具错误归到工具名」
「生成窗口按触发者时间算」这些容易写错的口径。
"""
import builtins
import importlib.util
import io
import json
import os
import tempfile
import time
import unittest
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]

spec = importlib.util.spec_from_file_location("wb_usage_test", ROOT / "wb_usage.py")
wb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wb)

SID = "0ec5ca32-2a8f-4d36-8de2-c7f2ff0299e2"


def usage(prompt, completion, reasoning=0, cached=0, credit=0.1):
    return {
        "prompt_tokens": prompt, "completion_tokens": completion,
        "total_tokens": prompt + completion,
        "completion_tokens_details": {"reasoning_tokens": reasoning, "cached_tokens": 0},
        "prompt_tokens_details": {"cached_tokens": cached},
        "prompt_cache_hit_tokens": cached, "prompt_cache_miss_tokens": prompt - cached,
        "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0,
        "prompt_cache_write_tokens": 0, "credit": credit,
    }


def rec(rtype, ts, **kw):
    base = {"id": f"{rtype}-{ts}", "type": rtype, "timestamp": ts, "sessionId": SID,
            "cwd": "d:\\work\\demo", "_meta": {}}
    base.update(kw)
    return base


def call(ts, req, step, prompt, completion, tool="Bash", model="deepseek-v4.1-flash", **kw):
    return rec("function_call", ts, callId=f"c-{req}-{step}", name=tool,
               providerData={"conversationRequestId": req, "stepSeq": step, "model": model,
                             "agent": "cli", "rawUsage": usage(prompt, completion, **kw)})


def result(ts, req, step, status="completed", tool="Bash"):
    return rec("function_call_result", ts, callId=f"c-{req}-{step}", name=tool, status=status,
               providerData={"conversationRequestId": req, "stepSeq": step})


@contextmanager
def count_opens():
    """数 .jsonl 正文打开次数：parse_transcript 走 Path.open → io.open（builtins 兜底）。"""
    state = {"n": 0, "paths": []}
    real = io.open

    def counting(file, *a, **kw):
        s = str(file)
        if s.endswith(".jsonl"):
            state["n"] += 1
            state["paths"].append(os.path.basename(s))
        return real(file, *a, **kw)

    io.open = counting
    builtins.open = counting
    try:
        yield state
    finally:
        io.open = real
        builtins.open = real


def bump_mtime(path, delta_ns=1_000_000):
    """显式抬升 mtime：同一测试内两次写盘若落进文件系统时钟同一刻，缓存键会分不开。"""
    st = path.stat()
    ns = st.st_mtime_ns + delta_ns
    os.utime(path, ns=(ns, ns))


class ParseTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "projects" / "d-work-demo"
        self.root.mkdir(parents=True)
        self.path = self.root / f"{SID}.jsonl"

    def write(self, rows):
        self.path.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
                             encoding="utf-8")
        wb.cache_clear()

    def test_turns_requests_tools_and_errors(self):
        self.write([
            rec("session-meta", 1000),
            rec("message", 1000, role="user", content=[]),
            rec("ai-title", 1100, aiTitle="演示会话"),
            call(3000, "r1", 1, 1000, 100, cached=800, credit=0.2),
            result(3500, "r1", 1),
            call(6000, "r1", 2, 1200, 200, reasoning=50, cached=900, credit=0.3),
            result(6800, "r1", 2, status="incomplete"),
            rec("message", 9000, role="user", content=[]),
            call(12000, "r2", 1, 1500, 300, tool="Edit", credit=0.4),
        ])
        parsed = wb.parse_transcript(self.path)
        self.assertEqual(parsed["turns"], 2)
        self.assertEqual(len(parsed["requests"]), 3)          # 三次模型调用
        self.assertEqual(parsed["tool_calls"], 3)
        self.assertEqual(parsed["tool_errors"], 1)
        self.assertEqual(parsed["title"], "演示会话")
        self.assertEqual(parsed["model"], "deepseek-v4.1-flash")
        self.assertAlmostEqual(parsed["credit"], 0.9, places=4)
        by_tool = {t["name"]: t for t in parsed["tools"]}
        self.assertEqual(by_tool["Bash"]["count"], 2)
        self.assertEqual(by_tool["Bash"]["errors"], 1)        # 错误归属到发起调用的工具
        self.assertEqual(by_tool["Edit"]["count"], 1)

        summ = wb.summarize(parsed)
        self.assertEqual(summ["requests"], 3)
        self.assertEqual(summ["input"], 3700)                 # 1000+1200+1500
        self.assertEqual(summ["output"], 600)
        self.assertEqual(summ["reasoning"], 50)
        self.assertEqual(summ["cache_read"], 1700)
        self.assertEqual(summ["total"], 4300)
        self.assertEqual(summ["tool_calls"], 3)

    def test_generation_window_uses_trigger_timestamp(self):
        self.write([
            rec("message", 1000, role="user", content=[]),
            call(3000, "r1", 1, 1000, 500),          # 用户消息 → 响应：2000ms
            result(3500, "r1", 1),
            call(4000, "r1", 2, 1000, 100),          # 工具结果 → 响应：500ms
        ])
        parsed = wb.parse_transcript(self.path)
        first, second = parsed["requests"][0], parsed["requests"][1]
        self.assertEqual(first["gen_ms"], 2000)
        self.assertEqual(first["tps"], 250.0)
        self.assertEqual(second["gen_ms"], 500)
        self.assertEqual(second["tps"], 200.0)

    def test_dedupes_same_request_step(self):
        """同一步在 reasoning 与 function_call 两条记录里都会带 rawUsage，只算一次（取较大值）。"""
        rows = [
            rec("message", 1000, role="user", content=[]),
            rec("reasoning", 3000, providerData={"conversationRequestId": "r1", "stepSeq": 1,
                                                 "model": "m", "rawUsage": usage(1000, 80)}),
            call(3010, "r1", 1, 1000, 120),
        ]
        self.write(rows)
        parsed = wb.parse_transcript(self.path)
        self.assertEqual(len(parsed["requests"]), 1)
        self.assertEqual(parsed["requests"][0]["output"], 120)
        self.assertEqual(wb.summarize(parsed)["total"], 1120)

    def test_bad_lines_and_missing_usage_are_tolerated(self):
        self.path.write_text(
            '{"type":"message","role":"user","timestamp":1000}\n'
            '{not json\n'
            '{"type":"function_call","timestamp":2000,"providerData":{}}\n'
            '{"type":"function_call","timestamp":3000,"providerData":{"rawUsage":'
            '{"prompt_tokens":10,"completion_tokens":5}}}\n',
            encoding="utf-8")
        wb.cache_clear()
        parsed = wb.parse_transcript(self.path)
        self.assertEqual(parsed["turns"], 1)
        self.assertEqual(len(parsed["requests"]), 1)          # 只有带 rawUsage 的那条算请求
        self.assertEqual(parsed["requests"][0]["prompt"], 10)

    def test_aggregates_are_path_and_window_scoped(self):
        self.write([
            rec("message", 1000, role="user", content=[]),
            call(3000, "r1", 1, 100, 10),
        ])
        with mock.patch.dict(os.environ, {"WORKBUDDY_HOME": self.tmp.name}):
            proj = wb.aggregate_cwd("D:/work/demo")            # 大小写与分隔符都该归一
            self.assertEqual(proj["sessions"], 1)
            self.assertEqual(proj["total"], 110)
            today = wb.aggregate_since(0)
            self.assertEqual(today["requests"], 1)
            future = wb.aggregate_since(10 ** 15)
            self.assertEqual(future["requests"], 0)

    def test_tool_durations_and_turn_tool_counts(self):
        """工具耗时 = 调用→结果；本轮工具数按「最后一条用户消息之后」统计，且只数调用。"""
        self.write([
            rec("message", 1000, role="user", content=[]),
            call(3000, "r1", 1, 1000, 100, tool="Bash"),
            result(3500, "r1", 1, tool="Bash"),
            call(6000, "r1", 2, 1200, 100, tool="Edit"),
            result(6400, "r1", 2, tool="Edit", status="incomplete"),
        ])
        parsed = wb.parse_transcript(self.path)
        by_tool = {t["name"]: t for t in parsed["tools"]}
        self.assertEqual(by_tool["Bash"]["ms"], 500)
        self.assertEqual(by_tool["Edit"]["ms"], 400)
        turn = wb.last_turn(parsed)
        self.assertEqual(turn["tool_calls"], 2)     # 两次调用（结果事件不重复计数）
        self.assertEqual(turn["tool_errors"], 1)    # 一条结果失败

    def test_missing_file_returns_empty(self):
        parsed = wb.parse_transcript(self.root / "不存在.jsonl")
        self.assertEqual(parsed["requests"], [])
        self.assertEqual(parsed["turns"], 0)


class CacheAndListingTests(unittest.TestCase):
    """有界读盘缓存与目录清单哨兵（specs/workbuddy-transcript-cache.md）。

    锁口径：未变热帧零正文打开；变更帧只重读必要文件；超限走 LRU 淘汰而不是整表
    清空；同 size 同 mtime_ns 的换文件替换靠 inode 识别；缓存命中与冷解析逐字段一致。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "projects" / "d-work-demo"
        self.root.mkdir(parents=True)
        wb.cache_clear()
        self.addCleanup(wb.cache_clear)

    def env(self):
        return mock.patch.dict(os.environ, {"WORKBUDDY_HOME": self.tmp.name})

    def write(self, name, rows):
        p = self.root / name
        p.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
                     encoding="utf-8")
        return p

    def session_rows(self, req="r1", output=10, cwd=None):
        rows = [rec("message", 1000, role="user", content=[]),
                call(3000, req, 1, 100, output)]
        if cwd:
            rows[0]["cwd"] = rows[1]["cwd"] = cwd
        return rows

    def test_hot_frame_reopens_nothing_and_change_rereads_one(self):
        p = self.write(f"{SID}.jsonl", self.session_rows())
        with self.env(), count_opens() as c:
            wb.aggregate_since(0)                     # 冷帧：读一次
            wb.aggregate_cwd("D:/work/demo")          # 同帧第二个聚合：命中缓存
            self.assertEqual(c["n"], 1)
            wb.aggregate_since(0)                     # 未变热帧：零重读
            self.assertEqual(c["n"], 1)
        rows = self.session_rows(output=20)
        p.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
                     encoding="utf-8")
        bump_mtime(p)
        with self.env(), count_opens() as c:
            agg = wb.aggregate_since(0)
            self.assertEqual(c["n"], 1)                  # 只重读被改写的文件
            self.assertEqual(c["paths"], [f"{SID}.jsonl"])
            self.assertEqual(agg["output"], 20)       # 读到的是新内容，不是缓存

    def test_same_size_same_mtime_replacement_detected_by_inode(self):
        """原子改名保存会把旧 mtime 一并带回：同 size 同 mtime_ns 只剩 inode 可辨。"""
        p = self.write(f"{SID}.jsonl", self.session_rows(output=10))
        first = wb.parse_transcript(p)
        self.assertEqual(first["requests"][0]["output"], 10)
        ns = p.stat().st_mtime_ns
        other = self.write("replacement-src.jsonl", self.session_rows(output=99))
        self.assertEqual(other.stat().st_size, p.stat().st_size)
        os.utime(other, ns=(ns, ns))
        ino_before = p.stat().st_ino
        os.replace(other, p)
        self.assertEqual(p.stat().st_mtime_ns, ns)          # mtime 被替换方带回
        self.assertNotEqual(p.stat().st_ino, ino_before)    # 只有 inode 变了
        second = wb.parse_transcript(p)
        self.assertEqual(second["requests"][0]["output"], 99)   # 不许返回陈旧缓存

    def test_listing_picks_up_added_and_removed_files(self):
        self.write(f"{SID}.jsonl", self.session_rows())
        with self.env():
            self.assertEqual(wb.aggregate_since(0)["sessions"], 1)
            self.assertEqual(wb.aggregate_since(0)["sessions"], 1)   # 哨兵命中复用清单
            self.write("b.jsonl", self.session_rows(req="r2"))
            self.assertEqual(wb.aggregate_since(0)["sessions"], 2)   # 新文件计入
            (self.root / f"{SID}.jsonl").unlink()
            self.assertEqual(wb.aggregate_since(0)["sessions"], 1)   # 删除被剔除

    def test_truncate_and_std_replace_reread_exactly_one_file(self):
        keep = self.write("keep.jsonl", self.session_rows())
        victim = self.write("victim.jsonl", self.session_rows(req="r2"))
        with self.env():
            wb.aggregate_since(0)                                 # 冷帧
            victim.write_text(json.dumps(self.session_rows(req="r3")[1]) + "\n",
                              encoding="utf-8")                   # 截断成单行
            bump_mtime(victim)
            with count_opens() as c:
                agg = wb.aggregate_since(0)
            self.assertEqual(c["paths"], ["victim.jsonl"])
            self.assertEqual(agg["sessions"], 2)                  # keep 未被重读但仍在
            new_body = json.dumps(self.session_rows(req="r4")[1]) + "\n"
            with keep.open("w", encoding="utf-8", newline="") as f:   # newline=""：Windows 文本模式 \n→\r\n 会虚增字节数
                f.write(new_body)
            self.assertEqual(len(new_body), keep.stat().st_size)  # 同 size，内容不同
            bump_mtime(keep)
            with count_opens() as c:
                wb.aggregate_since(0)
            self.assertEqual(c["paths"], ["keep.jsonl"])

    def test_cross_day_window_is_boundary_exact(self):
        """本地零点两侧：零点前的请求不算今日。since_ms 显式传参，不读墙钟。"""
        midnight = int(time.mktime(datetime(2026, 5, 10).timetuple())) * 1000
        self.write("yesterday.jsonl",
                   [rec("message", midnight - 2000, role="user", content=[]),
                    call(midnight - 1000, "r0", 1, 100, 10)])
        self.write("today.jsonl",
                   [rec("message", midnight + 1000, role="user", content=[]),
                    call(midnight + 2000, "r1", 1, 200, 20)])
        with self.env():
            agg = wb.aggregate_since(midnight)
            full = wb.aggregate_since(0)
        self.assertEqual(agg["requests"], 1)
        self.assertEqual(agg["input"], 200)
        self.assertEqual(full["requests"], 2)

    def test_cwd_switch_moves_session_between_projects(self):
        p = self.write(f"{SID}.jsonl", self.session_rows(cwd="D:\\work\\demo"))
        with self.env():
            self.assertEqual(wb.aggregate_cwd("D:/work/demo")["sessions"], 1)
        rows = self.session_rows(cwd="D:\\work\\other")
        p.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
                     encoding="utf-8")
        bump_mtime(p)
        with self.env():
            self.assertEqual(wb.aggregate_cwd("D:/work/demo")["sessions"], 0)
            self.assertEqual(wb.aggregate_cwd("D:/work/other")["sessions"], 1)

    def test_repaired_bad_line_is_read_on_next_frame(self):
        p = self.root / f"{SID}.jsonl"
        p.write_text("{not json\n" + json.dumps(call(3000, "r1", 1, 100, 10)) + "\n",
                     encoding="utf-8")
        parsed = wb.parse_transcript(p)
        self.assertEqual(len(parsed["requests"]), 1)      # 坏行跳过，好记录照常出数
        p.write_text(json.dumps(rec("message", 1000, role="user", content=[])) + "\n"
                     + json.dumps(call(3000, "r1", 1, 100, 10)) + "\n", encoding="utf-8")
        bump_mtime(p)
        with count_opens() as c:
            repaired = wb.parse_transcript(p)
        self.assertEqual(c["n"], 1)                          # 修复后必须真读盘，不能拿旧缓存
        self.assertEqual(repaired["turns"], 1)

    def test_second_parse_hits_cache_and_keeps_dedup(self):
        rows = [rec("message", 1000, role="user", content=[]),
                rec("reasoning", 3000, providerData={"conversationRequestId": "r1",
                                                     "stepSeq": 1, "model": "m",
                                                     "rawUsage": usage(1000, 80)}),
                call(3010, "r1", 1, 1000, 120)]
        p = self.write(f"{SID}.jsonl", rows)
        first = wb.parse_transcript(p)
        with count_opens() as c:
            second = wb.parse_transcript(p)
        self.assertEqual(c["n"], 0)
        self.assertIs(first, second)                      # 命中缓存返回同一对象
        self.assertEqual(len(first["requests"]), 1)       # request+step 去重口径不变
        self.assertEqual(first["requests"][0]["output"], 120)

    def test_cache_is_lru_bounded_not_bulk_cleared(self):
        paths = [self.write(f"s{i}.jsonl", self.session_rows(req=f"r{i}"))
                 for i in range(5)]
        with mock.patch.object(wb, "_CACHE_MAX", 3), \
                mock.patch.object(wb, "_CACHE_WEIGHT_MAX", 10 ** 9):
            for p in paths:
                wb.parse_transcript(p)
            self.assertEqual(len(wb._CACHE), 3)           # 淘汰最旧，不是整表清空
            with count_opens() as c:
                wb.parse_transcript(paths[-1])            # 最新条目仍在
                wb.parse_transcript(paths[1])
                self.assertEqual(c["n"], 1)                  # 只有被淘汰的 s0 需要重读
            wb.parse_transcript(paths[1])                 # 触碰后变最新
            for p in paths[2:4]:
                wb.parse_transcript(p)
            self.assertIn(str(paths[1]), {k[0] for k in wb._CACHE})   # 触碰过的被保住

    def test_weight_cap_evicts_before_entry_cap(self):
        """工具/事件很重的会话不能只靠条目数兜内存：体积上限先触发。"""
        paths = [self.write(f"w{i}.jsonl", self.session_rows(req=f"r{i}"))
                 for i in range(3)]
        with mock.patch.object(wb, "_CACHE_MAX", 100), \
                mock.patch.object(wb, "_CACHE_WEIGHT_MAX", 3):
            for p in paths:
                wb.parse_transcript(p)
            self.assertEqual(len(wb._CACHE), 1)           # 每条 weight=2，6>3 淘汰到 ≤3

    def test_aggregate_cwd_summary_bypasses_full_cache_when_over_limit(self):
        """完整缓存压到 4 条、20 个文件分 3 个 cwd：cwd 不匹配的靠轻量摘要直通，
        第二帧正文打开数为 0。没有摘要层时顺序扫描是 LRU 最坏访问模式，必然重读。"""
        ns_base = 1_700_000_000_000_000_000

        def make(name, cwd, ns):
            p = self.write(name, self.session_rows(req="r-" + name, cwd=cwd))
            os.utime(p, ns=(ns, ns))
            return p

        for i in range(17):   # 不匹配 cwd（mtime 较新，「新到旧」迭代排在前）
            make(f"n{i}.jsonl", "D:\\work\\b" if i % 2 else "D:\\work\\c",
                 ns_base + (i + 1) * 1_000_000)
        for i in range(3):    # 匹配 cwd（mtime 最旧，帧 1 最后解析、恰好占住缓存）
            make(f"m{i}.jsonl", "D:\\work\\a", ns_base)
        with mock.patch.object(wb, "_CACHE_MAX", 4), \
                mock.patch.object(wb, "_CACHE_WEIGHT_MAX", 10 ** 9), self.env():
            with count_opens() as c1:
                first = wb.aggregate_cwd("D:/work/a")
            self.assertEqual(c1["n"], 20)                 # 冷帧：全部读一遍
            self.assertEqual(first["sessions"], 3)
            with count_opens() as c2:
                second = wb.aggregate_cwd("D:/work/a")
            self.assertEqual(c2["n"], 0)                  # 摘要直通：零读盘
            self.assertEqual(second["total"], first["total"])
            self.assertEqual(len(wb._CACHE), 4)           # 完整缓存没被不匹配文件冲刷

    def test_summary_cache_invalidated_by_id_changes(self):
        ns = 1_700_000_000_000_000_000
        p = self.write("s.jsonl", self.session_rows(cwd="D:\\work\\a"))
        os.utime(p, ns=(ns, ns))
        with self.env():
            self.assertEqual(wb.aggregate_cwd("D:/work/a")["sessions"], 1)
            p.write_text(json.dumps(self.session_rows(cwd="D:\\work\\a")[1]) + "\n",
                         encoding="utf-8")                # 截断：同 mtime、size 变
            os.utime(p, ns=(ns, ns))
            self.assertEqual(wb.aggregate_cwd("D:/work/a")["sessions"], 1)
            other = self.write("t.jsonl", self.session_rows(cwd="D:\\work\\b"))
            size = other.stat().st_size
            os.utime(other, ns=(p.stat().st_mtime_ns, p.stat().st_mtime_ns))
            ino = p.stat().st_ino
            os.replace(other, p)                          # 同 size 同 mtime 换 inode，cwd 换项目
            self.assertEqual(p.stat().st_size, size)
            self.assertNotEqual(p.stat().st_ino, ino)
            self.assertEqual(wb.aggregate_cwd("D:/work/a")["sessions"], 0)
            self.assertEqual(wb.aggregate_cwd("D:/work/b")["sessions"], 1)
            p.unlink()                                    # 删除
            self.assertEqual(wb.aggregate_cwd("D:/work/b")["sessions"], 0)
            self.assertEqual(wb.aggregate_cwd("D:/work/a")["sessions"], 0)

    def test_summary_cache_is_bounded(self):
        paths = [self.write(f"u{i}.jsonl", self.session_rows(req=f"r{i}", cwd="D:\\work\\a"))
                 for i in range(5)]
        with mock.patch.object(wb, "_SUMMARY_MAX", 3):
            for p in paths:
                wb.parse_transcript(p)
            self.assertEqual(len(wb._SUMMARY), 3)         # LRU 淘汰，不是整表清空

    def test_failed_parse_records_empty_summary(self):
        """读失败记 \"\" 摘要：同一文件身份下一帧不再反复重试读盘（文件变更即换键重读）。"""
        p = self.write(f"{SID}.jsonl", self.session_rows(cwd="D:\\work\\a"))
        wb.cache_clear()
        with self.env():
            with mock.patch.object(Path, "open", side_effect=PermissionError(13, "denied")):
                self.assertEqual(wb.aggregate_cwd("D:/work/a")["sessions"], 0)
            self.assertEqual(wb._SUMMARY.get(wb._file_key(p, p.stat())), "")
            with count_opens() as c:
                self.assertEqual(wb.aggregate_cwd("D:/work/a")["sessions"], 0)
            self.assertEqual(c["n"], 0)

    def test_listing_rebuild_catches_file_created_during_scan(self):
        """哨兵先取、glob 后复核：扫描期间新建的文件当帧就进清单，不会被
        「旧清单 + 新哨兵」掩盖到 5s 兜底（旧顺序下本用例必红）。"""
        self.write(f"{SID}.jsonl", self.session_rows())
        real_sentinel = wb._dir_sentinel
        calls = {"n": 0}

        def sentinel_with_injection(root):
            s = real_sentinel(root)
            calls["n"] += 1
            if calls["n"] == 1:
                self.write("late.jsonl", self.session_rows(req="r-late"))
            return s

        with self.env(), mock.patch.object(wb, "_dir_sentinel", sentinel_with_injection):
            names = {p.name for p, _st in wb._transcripts()}
        self.assertIn("late.jsonl", names)                # 当帧发现（复核不一致 → 重扫）
        self.assertGreaterEqual(calls["n"], 3)            # 哨兵 → glob → 复核 → 重扫
        with self.env():
            self.assertIn("late.jsonl", {p.name for p in wb.transcript_paths()})


class CostTests(unittest.TestCase):
    """预估费用：别名映射、未收录模型不冒充 0、聚合求和、价表缺失降级。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        # 价表缓存重定向到临时目录：读开发机真实 pricing-cache.json 的话，models.dev
        # 改价经 12h 同步落盘后，下面的精确牌价断言会随机红（内置表本身是确定的）
        wb._pricing.configure({}, config_dir=self.tmp.name)
        self.root = Path(self.tmp.name) / "projects" / "d-work-demo"
        self.root.mkdir(parents=True)
        self.path = self.root / f"{SID}.jsonl"

    def write(self, rows):
        self.path.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
                             encoding="utf-8")
        wb.cache_clear()

    def test_non_object_json_lines_are_skipped(self):
        """合法 JSON 但非对象（数组/字符串行）必须跳过：单行坏正文不能炸整帧解析。"""
        self.path.write_text(
            "[1, 2]\n"
            '"str-line"\n'
            + json.dumps(rec("message", 1000, role="user", content=[]), ensure_ascii=False) + "\n"
            + json.dumps(call(3000, "r1", 1, 100, 10), ensure_ascii=False) + "\n",
            encoding="utf-8")
        wb.cache_clear()
        parsed = wb.parse_transcript(self.path)
        self.assertEqual(parsed["turns"], 1)
        self.assertEqual(len(parsed["requests"]), 1)
        self.assertEqual(parsed["requests"][0]["prompt"], 100)

    def test_alias_resolves_v41_to_the_only_v41_entry(self):
        # 价表里官方 family 只到 v4；v4.1 必须走别名，否则会按 v4 低估
        self.assertEqual(wb.price_alias("DeepSeek-V4.1-Flash"), "deepseek-v4-1-flash-1017")
        self.assertEqual(wb.price_alias("deepseek-v4-pro"), "deepseek-v4-pro")
        usd, meta = wb.model_cost("deepseek-v4.1-flash", 1_000_000, 100_000, 0, 0)
        self.assertIsNotNone(usd)
        self.assertTrue(meta["priced"])
        self.assertEqual(meta["key"], "deepseek-v4-1-flash-1017")
        self.assertAlmostEqual(usd, 1_000_000 * 0.3 / 1e6 + 100_000 * 1.2 / 1e6, places=8)

    def test_unpriced_model_is_none_instead_of_fallback_rates(self):
        usd, meta = wb.model_cost("hy4-preview", 1_000_000, 100_000, 0, 0)
        self.assertIsNone(usd)                  # 不拿 DEFAULT_RATES 的 $1/$5 冒充
        self.assertFalse(meta["priced"])
        self.assertEqual(meta["reason"], "not-in-table")

    def test_summary_counts_only_priced_models_and_flags_partial(self):
        self.write([
            rec("message", 1000, role="user", content=[]),
            call(3000, "r1", 1, 1000, 100),
            call(4000, "r2", 1, 2000, 200, model="hy4-preview"),
        ])
        summ = wb.summarize(wb.parse_transcript(self.path))
        self.assertIsNotNone(summ["cost_usd"])
        self.assertTrue(summ["cost_partial"])
        self.assertEqual(summ["cost_unknown"], ["hy4-preview"])
        by_model = {m["model"]: m for m in summ["cost_models"]}
        self.assertTrue(by_model["deepseek-v4.1-flash"]["priced"])
        self.assertNotIn("cost_usd", by_model["hy4-preview"])

    def test_aggregates_sum_cost_and_merge_unknown_models(self):
        self.write([
            rec("message", 1000, role="user", content=[]),
            call(3000, "r1", 1, 1000, 100),
            call(4000, "r2", 1, 2000, 200, model="hy4-preview"),
        ])
        with mock.patch.dict(os.environ, {"WORKBUDDY_HOME": self.tmp.name}):
            today = wb.aggregate_since(0)
            proj = wb.aggregate_cwd("D:/work/demo")
        for agg in (today, proj):
            self.assertIsNotNone(agg["cost_usd"])
            self.assertTrue(agg["cost_partial"])
            self.assertEqual(agg["cost_unknown"], ["hy4-preview"])

    def test_project_aggregate_has_model_breakdown(self):
        self.write([
            rec("message", 1000, role="user", content=[]),
            call(3000, "r1", 1, 1000, 100),
            call(4000, "r1", 2, 1200, 100),
        ])
        with mock.patch.dict(os.environ, {"WORKBUDDY_HOME": self.tmp.name}):
            proj = wb.aggregate_cwd("D:/work/demo")
        self.assertEqual(proj["turns"], 1)
        self.assertEqual(len(proj["models"]), 1)
        self.assertEqual(proj["models"][0]["requests"], 2)
        self.assertIsNotNone(proj["models"][0]["cost_usd"])

    def test_missing_pricing_module_degrades_to_unavailable(self):
        with mock.patch.object(wb, "_pricing", None):
            usd, meta = wb.model_cost("deepseek-v4.1-flash", 1000, 100, 0, 0)
            self.assertIsNone(usd)
            self.assertEqual(meta["reason"], "no-pricing")
            parsed = wb.summarize({"requests": [], "turns": 0})
            self.assertIsNone(parsed["cost_usd"])


if __name__ == "__main__":
    unittest.main()
