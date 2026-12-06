# -*- coding: utf-8 -*-
"""会话资源中心 worker 的进程间协议测试（specs/session-assets-data.md §2、§3）。

覆盖：畸形帧不崩进程、按操作拒绝多余键、未登记与代际不符、异常文本不外传、stderr 只有脱敏诊断、stdout 每个请求
恰好一行应答、请求行长度上限、UTF-8 往返（含中文与表情）、EOF 退出、命令行入口，以及一个真实子进程的端到端
往返（隔离 HOME 与环境变量，库是合成夹具）。`handle()` 的在进程用例覆盖协议语义，子进程用例只验入口、编码与退出码。
"""
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.session_assets_case import FixtureCase, load_modules  # noqa: E402


MODULE = ROOT / "plugins" / "zcode-token-usage-statusbar" / "assets_query.py"
PROJECT = {"kind": "project", "host": "zcode", "hostId": "local", "projectId": "prj-alpha"}
KEEP_ENV = ("PATH", "SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP")
OPS_NEEDING_SCOPE = ("snapshot", "list", "sessions", "detail", "references", "content", "check_reference", "locator")


class WorkerProtocolTests(FixtureCase):
    TAG = "serve"

    def handle(self, request, **kwargs):
        return self.worker.handle(request, **kwargs)

    def test_ping_needs_no_scope(self):
        self.assertIsNone(self.worker.index)
        response = self.handle({"id": 7, "op": "ping"})
        self.assertEqual(response, {"id": 7, "ok": True, "v": 1, "py": "%d.%d" % sys.version_info[:2]})
        self.handle({"id": 1, "op": "ping"})
        self.assertEqual(self.handle({"id": 2, "op": "list", "generation": 1})["error"],
                         {"code": "scope_unbound", "reason": "no_scope"})

    def test_malformed_frames_are_rejected_without_crashing(self):
        cases = [
            ([], "not_object", None), ("ping", "not_object", None), (None, "not_object", None), (5, "not_object", None),
            ({"op": "ping"}, "bad_id", None), ({"id": "1", "op": "ping"}, "bad_id", None),
            ({"id": 0, "op": "ping"}, "bad_id", None), ({"id": -3, "op": "ping"}, "bad_id", None),
            ({"id": True, "op": "ping"}, "bad_id", None), ({"id": 1.0, "op": "ping"}, "bad_id", None),
            ({"id": None, "op": "ping"}, "bad_id", None),
            ({"id": 3, "op": "DROP TABLE"}, "unknown_op", 3), ({"id": 3}, "unknown_op", 3),
            ({"id": 3, "op": ["ping"]}, "unknown_op", 3), ({"id": 3, "op": None}, "unknown_op", 3),
            ({"id": 4, "op": "ping", "generation": 1}, "unknown_key", 4),
            ({"id": 4, "op": "snapshot", "generation": 1, "extra": True}, "unknown_key", 4),
            ({"id": 4, "op": "list", "generation": 1, "path": "/etc/passwd"}, "unknown_key", 4),
            ({"id": 4, "op": "list", "generation": 1, "sql": "select 1"}, "unknown_key", 4),
            ({"id": 4, "op": "open_scope", "generation": 1, "db": "/tmp/x.sqlite", "scope": dict(PROJECT), "sessions": []},
             "unknown_key", 4),
            ({"id": 4, "op": "open_scope", "generation": 1, "sessions": []}, "missing_field", 4),
            ({"id": 4, "op": "list"}, "missing_field", 4),
            ({"id": 4, "op": "detail", "generation": 1}, "missing_field", 4),
            ({"id": 4, "op": "content", "generation": 1, "assetId": "a" * 33}, "missing_field", 4),
            ({"id": 4, "op": "check_reference", "generation": 1}, "missing_field", 4),
        ]
        for request, reason, request_id in cases:
            with self.subTest(request=request):
                self.assertEqual(self.handle(request), {"id": request_id, "ok": False,
                                                        "error": {"code": "invalid_input", "reason": reason}})
        # 一串畸形帧之后 worker 照常工作
        self.assertTrue(self.handle({"id": 9, "op": "ping"})["ok"])
        self.ok(self.open(1, self.members("alpha-main")))
        self.assertIn("report.md", self.names(1))

    def test_every_op_but_ping_needs_a_scope(self):
        requests = {"snapshot": {}, "list": {}, "sessions": {},
                    "detail": {"assetId": "a" + "0" * 32}, "references": {"assetId": "a" + "0" * 32},
                    "content": {"assetId": "a" + "0" * 32, "mode": "text"},
                    "check_reference": {"refId": "r" + "0" * 32}, "locator": {"assetId": "a" + "0" * 32}}
        self.assertEqual(tuple(requests), OPS_NEEDING_SCOPE)
        for op, extra in requests.items():
            with self.subTest(op=op):
                self.assertError(self.handle(dict(extra, id=1, op=op, generation=1)), "scope_unbound", "no_scope")

    def test_generation_must_match_on_every_op(self):
        self.ok(self.open(1, self.members("alpha-main")))
        asset = self.by_name(1, "report.md")["assetId"]
        reference = self.ok(self.call("list", 1, filter={"collection": "references"}))["items"][0]
        ref = self.references(1, reference["assetId"])[0]["refId"]
        requests = {"snapshot": {}, "list": {}, "sessions": {}, "detail": {"assetId": asset},
                    "references": {"assetId": asset}, "content": {"assetId": asset, "mode": "text"},
                    "check_reference": {"refId": ref}, "locator": {"assetId": asset}}
        for op, extra in requests.items():
            with self.subTest(op=op):
                self.assertError(self.handle(dict(extra, id=1, op=op, generation=2)),
                                 "stale_generation", "generation_mismatch")
                for bad in (0, True, "1", None, 1 << 40):
                    self.assertError(self.handle(dict(extra, id=1, op=op, generation=bad)),
                                     "invalid_input", "bad_generation")
                self.assertTrue(self.handle(dict(extra, id=1, op=op, generation=1))["ok"], op)

    def test_rejected_frames_do_not_change_state(self):
        self.ok(self.open(1, self.members("alpha-main")))
        before = self.names(1)
        rejected = [
            {"id": 1, "op": "open_scope", "generation": 2, "scope": dict(PROJECT), "sessions": self.members("beta-main"),
             "path": "/x"},
            {"id": 1, "op": "open_scope", "generation": 2, "scope": dict(PROJECT, hostId="remote"),
             "sessions": self.members("beta-main")},
            {"id": 1, "op": "open_scope", "generation": 2, "scope": dict(PROJECT),
             "sessions": [{"sessionId": "sess_x", "title": "t", "archived": False, "cwd": "/x"}]},
            {"id": 1, "op": "list", "generation": 1, "filter": {"type": "photo"}},
            {"id": 1, "op": "content", "generation": 1, "assetId": self.by_name(1, "report.md")["assetId"],
             "mode": "raw", "path": "/etc/passwd"},
        ]
        codes = ["invalid_input", "remote_unsupported", "invalid_input", "invalid_input", "invalid_input"]
        for request, code in zip(rejected, codes):
            with self.subTest(request=request["op"]):
                self.assertError(self.handle(request), code)
        self.assertIs(self.worker.index.generation, 1)
        self.assertEqual(self.names(1), before)
        self.assertError(self.handle({"id": 1, "op": "list", "generation": 2}), "stale_generation", "generation_mismatch")

    def test_exception_text_never_leaves_the_worker(self):
        marker = "/Users/someone/secret-" + "x" * 20 + "/db.sqlite"

        def exploding():
            raise RuntimeError("boom at " + marker)

        logs = []
        self.worker = self.aq.Worker(db_path=exploding, artifact_root=str(self.fx.artifacts_dir),
                                     home=str(self.fx.home), env={})
        response = self.handle({"id": 5, "op": "open_scope", "generation": 1, "scope": dict(PROJECT),
                                "sessions": self.members("alpha-main")}, log=lambda **fields: logs.append(fields))
        self.assertEqual(response, {"id": 5, "ok": False, "error": {"code": "unavailable", "reason": "internal_error"}})
        self.assertNotIn("secret", json.dumps(response) + json.dumps(logs))
        self.assertEqual(logs, [{"op": "open_scope", "code": "unavailable", "reason": "internal_error", "type": "RuntimeError"}])
        # 失败之后查询仍回错误而不是 0
        again = self.handle({"id": 6, "op": "list", "generation": 1})
        self.assertEqual(again["error"], {"code": "unavailable", "reason": "internal_error"})

    def test_log_callback_and_errors_carry_codes_not_paths(self):
        marker = str(self.fx.home / "no-such-dir" / "marker-db.sqlite")
        self.db_path = Path(marker)
        logs = []
        response = self.handle({"id": 1, "op": "open_scope", "generation": 1, "scope": dict(PROJECT),
                                "sessions": self.members("alpha-main")}, log=lambda **fields: logs.append(fields))
        self.assertError(response, "unavailable", "database_not_found")
        self.assertError(self.handle({"id": 2, "op": "open_scope", "generation": 1, "scope": ["x"], "sessions": []},
                                     log=lambda **fields: logs.append(fields)), "invalid_input", "bad_scope")
        self.assertEqual(logs, [{"op": "open_scope", "code": "unavailable", "reason": "database_not_found", "type": None},
                                {"op": "open_scope", "code": "invalid_input", "reason": "bad_scope", "type": None}])
        self.assertNotIn("marker", json.dumps(logs))
        self.assertNotIn("marker", json.dumps(response))

    def test_default_arguments_match_the_real_entry_point(self):
        """真实入口用缺省参数构造 Worker（库路径走 zusage.zcode_db_path、home 与环境都不显式传）：
        文件引用的路径策略遇到缺省 home 不能崩（曾把 PosixPath 当字符串用）。"""
        default = self.aq.Worker(db_path=lambda: self.fx.db_path, artifact_root=str(self.fx.artifacts_dir))
        response = default.handle({"id": 1, "op": "open_scope", "generation": 1, "scope": dict(PROJECT),
                                   "sessions": self.members("alpha-main")})
        self.assertTrue(response["ok"], response)
        references = default.handle({"id": 2, "op": "list", "generation": 1,
                                     "filter": {"collection": "references"}})["items"]
        self.assertEqual(sorted(item["name"] for item in references), ["archive.zip", "big.py", "notes.txt"])
        ref = default.handle({"id": 3, "op": "references", "generation": 1, "assetId": references[0]["assetId"]})["items"][0]
        self.assertTrue(default.handle({"id": 4, "op": "check_reference", "generation": 1, "refId": ref["refId"]})["ok"])

    def test_visible_text_drops_lone_surrogates(self):
        member = {"sessionId": self.fx.sessions["alpha-main"], "title": "a\ud800b\x00c", "archived": False}
        self.ok(self.open(1, [member]))
        session = self.ok(self.call("sessions", 1))["items"][0]
        self.assertEqual(session["title"], "ab c")
        json.dumps(session, ensure_ascii=False).encode("utf-8")           # 能按 UTF-8 落盘


class _Streams(object):
    """喂给 `serve()` 的三条内存流。"""

    def __init__(self, text="", raw=None):
        # stdin 是二进制流（`serve` 按字节读入）；`raw` 给不是合法 UTF-8 的入站字节
        self.stdin = io.BytesIO(raw if raw is not None else text.encode("utf-8"))
        self.text_stdin = io.TextIOWrapper(self.stdin, encoding="utf-8")   # 形如 sys.stdin：文本层带 .buffer
        self.stdout = io.StringIO()
        self.stderr = io.StringIO()

    @property
    def out(self):
        return [json.loads(line) for line in self.stdout.getvalue().splitlines()]

    @property
    def err(self):
        return [json.loads(line) for line in self.stderr.getvalue().splitlines()]


class ServeLoopTests(FixtureCase):
    TAG = "serve-loop"

    def run_serve(self, text, worker=None):
        streams = _Streams(text)
        code = self.aq.serve(streams.stdin, streams.stdout, streams.stderr, worker=self.worker if worker is None else worker)
        return code, streams

    def test_one_response_line_per_input_line_in_order(self):
        frames = ['{"id":1,"op":"ping"}', "not json", "", "[]", '{"id":2,"op":"nope"}', '{"id":3,"op":"list","generation":1}',
                  '{"id":4,"op":"ping"}']
        code, streams = self.run_serve("\n".join(frames) + "\n")
        self.assertEqual(code, 0)
        out = streams.out
        self.assertEqual([line["id"] for line in out], [1, None, None, None, 2, 3, 4])
        self.assertEqual([line["ok"] for line in out], [True, False, False, False, False, False, True])
        self.assertEqual([line["error"]["reason"] for line in out if not line["ok"]],
                         ["invalid_json", "invalid_json", "not_object", "unknown_op", "no_scope"])
        self.assertEqual(len(streams.stdout.getvalue().splitlines()), len(frames))
        self.assertTrue(streams.stdout.getvalue().endswith("\n"))
        self.assertNotIn("\r", streams.stdout.getvalue())
        # stderr 只记失败帧的错误码（与失败应答一一对应），不带帧内容
        self.assertEqual([(line["op"], line["code"], line["reason"]) for line in streams.err],
                         [(None, "invalid_input", "invalid_json"), (None, "invalid_input", "invalid_json"),
                          (None, "invalid_input", "not_object"), (None, "invalid_input", "unknown_op"),
                          ("list", "scope_unbound", "no_scope")])
        self.assertNotIn("not json", streams.stderr.getvalue())

    def test_request_line_limit(self):
        frame = '{"id":1,"op":"ping"}'
        exact = " " * (65536 - len(frame)) + frame                         # 恰好 64 KiB：仍然解析
        self.assertEqual(self.run_serve(exact + "\n")[1].out[0]["ok"], True)
        self.assertEqual(self.run_serve(" " * (65537 - len(frame)) + frame + "\n")[1].out,
                         [{"id": None, "ok": False, "error": {"code": "invalid_input", "reason": "request_too_large"}}])
        # 字节数而不是字符数：三万个汉字是 90000 字节
        self.assertEqual(self.run_serve("中" * 30000 + "\n")[1].out[0]["error"]["reason"], "request_too_large")
        self.assertEqual(self.run_serve("中" * 20000 + "\n")[1].out[0]["error"]["reason"], "invalid_json")
        # 超长帧之后下一条照常处理
        _, streams = self.run_serve("x" * 70000 + "\n" + frame + "\n")
        self.assertEqual([line["id"] for line in streams.out], [None, 1])

    def test_frame_limit_is_per_op(self):
        """帧上限按 op 分：`open_scope` 的成员清单随成员数线性增长，可到 `MAX_OPEN_BYTES`（64 KiB 只够几百个成员，
        大项目会被整体拒绝）；其余请求超过 `MAX_REQUEST_BYTES` 即拒。超过 `MAX_OPEN_BYTES` 的行不整段读入内存，
        丢到行尾后下一条照常处理。"""
        limit = self.aq.MAX_OPEN_BYTES
        frame = '{"id":1,"op":"ping"}'
        members = [{"sessionId": "sess_big_%04d" % n, "title": "t" * 200, "archived": False} for n in range(800)]
        opening = json.dumps({"id": 1, "op": "open_scope", "generation": 1, "scope": PROJECT, "sessions": members})
        self.assertGreater(len(opening.encode("utf-8")), 65536)
        out = self.run_serve(opening + "\n")[1].out
        self.assertEqual((out[0]["id"], out[0]["ok"], out[0]["status"]), (1, True, "empty"))
        for text in (json.dumps({"id": 2, "op": "list", "generation": 1, "cursor": "x" * 70000}),
                     " " * 70000 + frame, "[" * 70000):
            with self.subTest(head=text[:16]):
                self.assertEqual(self.run_serve(text + "\n")[1].out[0]["error"]["reason"], "request_too_large")
        # open_scope 放宽的只是体量：多余键照常被协议拒绝
        padded = json.dumps({"id": 2, "op": "open_scope", "generation": 1, "scope": PROJECT, "sessions": members,
                             "padding": "x" * 70000})
        self.assertEqual(self.run_serve(padded + "\n")[1].out,
                         [{"id": 2, "ok": False, "error": {"code": "invalid_input", "reason": "unknown_key"}}])
        # 两个上限都按字节计：二百八十万个汉字是 840 万字节，字符数在读入上限内、字节数超了
        self.assertEqual(self.run_serve("中" * 2800000 + "\n")[1].out[0]["error"]["reason"], "request_too_large")
        # 行长超过读入上限：丢弃到行尾，下一条照常；EOF 结尾的超长行同样丢弃
        _, streams = self.run_serve("x" * (limit + 10) + "\n" + frame + "\n")
        self.assertEqual([line["id"] for line in streams.out], [None, 1])
        self.assertEqual(streams.out[0]["error"], {"code": "invalid_input", "reason": "request_too_large"})
        self.assertEqual([line["id"] for line in self.run_serve("x" * (limit + 10))[1].out], [None])
        # 成员数上限不因帧上限放宽而变化
        too_many = dict(members[0], sessionId="sess_over")
        crowd = json.dumps({"id": 3, "op": "open_scope", "generation": 1, "scope": PROJECT,
                            "sessions": [dict(too_many, sessionId="sess_over_%05d" % n) for n in range(20001)]})
        response = self.run_serve(crowd + "\n")[1].out[0]
        self.assertEqual(response, {"id": 3, "ok": False, "error": {"code": "invalid_input", "reason": "bad_sessions"}})

    def test_eof_returns_zero_and_writes_nothing(self):
        code, streams = self.run_serve("")
        self.assertEqual((code, streams.stdout.getvalue(), streams.stderr.getvalue()), (0, "", ""))

    def test_stderr_holds_codes_only_and_never_paths(self):
        marker = str(self.fx.home / "absent" / "marker-db.sqlite")
        self.db_path = Path(marker)
        frames = [{"id": 1, "op": "ping"}, {"id": 2, "op": "list", "generation": 1},
                  {"id": 3, "op": "open_scope", "generation": 1, "scope": dict(PROJECT),
                   "sessions": [{"sessionId": "sess_x", "title": "t", "archived": False, "path": marker}]}]
        code, streams = self.run_serve("".join(json.dumps(frame) + "\n" for frame in frames))
        self.assertEqual(code, 0)
        self.assertEqual([line["id"] for line in streams.out], [1, 2, 3])
        self.assertEqual(streams.err, [{"op": "list", "code": "scope_unbound", "reason": "no_scope", "type": None},
                                       {"op": "open_scope", "code": "invalid_input", "reason": "unknown_key", "type": None}])
        self.assertNotIn("marker", streams.stderr.getvalue() + streams.stdout.getvalue())

    def test_stderr_never_echoes_an_unknown_op(self):
        """stderr 的 `op` 只记登记过的名字：未知 op 的原文是对端给的任意文本（最长 64 KiB），不进诊断流；
            未知键的值同样不进。"""
        marker = "ZQ-UNKNOWN-OP-" + "x" * 4096
        code, streams = self.run_serve(json.dumps({"id": 3, "op": marker}) + "\n" + '{"id":4,"op":"ping"}\n')
        self.assertEqual(code, 0)
        self.assertEqual(streams.err, [{"op": None, "code": "invalid_input", "reason": "unknown_op", "type": None}])
        self.assertNotIn("ZQ-UNKNOWN-OP", streams.stderr.getvalue())
        self.assertEqual([line["id"] for line in streams.out], [3, 4])
        logs = []
        self.worker.handle({"id": 5, "op": marker}, log=lambda **fields: logs.append(fields))
        self.worker.handle({"id": 6, "op": "ping", "path": marker}, log=lambda **fields: logs.append(fields))
        self.assertEqual([entry["op"] for entry in logs], [None, "ping"])
        self.assertNotIn("ZQ-UNKNOWN-OP", json.dumps(logs))

    def test_deeply_nested_frame_is_rejected_without_crashing(self):
        """嵌套极深的 JSON 帧同样按畸形帧处理（RecursionError 也是解析失败），之后的帧照常。"""
        code, streams = self.run_serve("[" * 30000 + "\n" + '{"id":1,"op":"ping"}\n')
        self.assertEqual(code, 0)
        self.assertEqual(streams.out[0],
                         {"id": None, "ok": False, "error": {"code": "invalid_input", "reason": "invalid_json"}})
        self.assertTrue(streams.out[1]["ok"])
        self.assertEqual(streams.err, [{"op": None, "code": "invalid_input", "reason": "invalid_json", "type": None}])

    def test_crlf_line_endings_are_accepted_and_a_lone_cr_is_not_a_separator(self):
        """分帧只认 LF：CRLF 行尾照样是一帧（行尾留下的 CR 是 JSON 空白），单独的 CR 不是分帧符。"""
        code, streams = self.run_serve('{"id":1,"op":"ping"}\r\n{"id":2,"op":"ping"}\r\n')
        self.assertEqual(code, 0)
        self.assertEqual([(line["id"], line["ok"]) for line in streams.out], [(1, True), (2, True)])
        code, streams = self.run_serve('{"id":1,"op":"ping"}\r{"id":2,"op":"ping"}\n')
        self.assertEqual(len(streams.out), 1, streams.out)                # 一行
        self.assertEqual(streams.out[0]["error"]["reason"], "invalid_json")

    def test_frame_reader_limits_bytes_not_characters(self):
        """读入上限按字节计（二进制流）：星形平面字符每个 4 字节，字符数在上限内、字节数超限的行同样判超长，
            单次读入不超过上限 + 1 字节；合法的多字节字符不会被读入边界切坏（先拼字节再解码）。"""

        class Probe(object):
            """记录单次 `readline` 请求上限的二进制流；`short` 限制每次返回的字节数（造出短读）。"""

            def __init__(self, data, short=None):
                self.buf, self.short, self.max_requested, self.sizes = io.BytesIO(data), short, 0, []

            def readline(self, size=-1):
                self.max_requested = max(self.max_requested, size)
                chunk = self.buf.readline(min(size, self.short) if self.short and size != -1 else size)
                self.sizes.append(len(chunk))
                return chunk

        limit = self.aq.MAX_OPEN_BYTES
        over = "🌿" * (limit // 4) + "xxxxx"        # limit + 5 字节，只有 limit // 4 + 5 个字符
        self.assertGreater(len(over.encode("utf-8")), limit)
        self.assertLessEqual(len(over), limit)
        probe = Probe((over + "\n" + '{"id":1,"op":"ping"}\n').encode("utf-8"))
        self.assertIs(self.aq._read_frame(probe), self.aq._OVERSIZED)
        self.assertLessEqual(probe.max_requested, limit + 1)
        self.assertEqual(self.aq._read_frame(probe), '{"id":1,"op":"ping"}')      # 丢到行尾，下一帧照常
        exact = "🌿" * (limit // 4)                 # 恰好 limit 字节：不算超长
        probe = Probe((exact + "\n").encode("utf-8"))
        frame = self.aq._read_frame(probe)
        self.assertEqual((len(frame), len(frame.encode("utf-8"))), (limit // 4, limit))
        text = "🌿中文" * 9                          # 短读：每次只给 7 字节，多字节字符跨块边界
        self.assertEqual(self.aq._read_frame(Probe((text + "\n").encode("utf-8"), short=7)), text)
        # 短读时已保留的字节累计也不超过上限 + 1：第二次读入只补足到上限 + 1，不是再给一整个上限
        probe = Probe((over + "\n").encode("utf-8"), short=limit // 2 + 2)
        self.assertIs(self.aq._read_frame(probe), self.aq._OVERSIZED)
        self.assertEqual(probe.sizes[1], (limit + 1) - (limit // 2 + 2))
        # 整条链：这样的行经 serve 回 request_too_large，之后的帧照常
        _, streams = self.run_serve(over + "\n" + '{"id":1,"op":"ping"}\n')
        self.assertEqual([(line["id"], line.get("error", {}).get("reason")) for line in streams.out],
                         [(None, "request_too_large"), (1, None)])

    def test_invalid_input_bytes_are_replaced_not_fatal(self):
        """入站不是合法 UTF-8 的字节替换成 U+FFFD：帧照常解析（拒绝与否只看语义），进程不崩。"""
        streams = _Streams(raw=b'{"id":1,"op":"ping","x":"\xff\xfe"}\n{"id":2,"op":"ping"}\n')
        self.assertEqual(self.aq.serve(streams.stdin, streams.stdout, streams.stderr, worker=self.worker), 0)
        self.assertEqual([(line["id"], line["ok"], line.get("error", {}).get("reason")) for line in streams.out],
                         [(1, False, "unknown_key"), (2, True, None)])

    def test_main_without_standard_input_exits_cleanly(self):
        """标准输入不存在（句柄已关闭）时没有请求可读：不报错、不输出，退出码 0。"""
        streams = _Streams("")
        with mock.patch.object(sys, "stdin", None), mock.patch.object(sys, "stdout", streams.stdout), \
                mock.patch.object(sys, "stderr", streams.stderr):
            self.assertEqual(self.aq.main(["serve"]), 0)
        self.assertEqual((streams.stdout.getvalue(), streams.stderr.getvalue()), ("", ""))

    def test_unusable_standard_streams_exit_cleanly_with_one_diagnostic(self):
        """标准输入读不出、标准输出写不出（对端已退出、流已关闭）：没有可继续的会话——各写一行脱敏诊断后干净退出 0，
            没有 traceback，异常文本不外传；`main` 同样不把异常抛出去。"""

        class Unreadable(object):
            def __init__(self, exc):
                self.exc = exc

            def readline(self, size=-1):
                raise self.exc("synthetic detail /synthetic/path")

        class Unwritable(object):
            def write(self, text):
                raise OSError("synthetic detail: broken pipe")

            def flush(self):
                pass

        unreadable = [{"op": None, "code": "unavailable", "reason": "stdin_unreadable", "type": "OSError"}]
        streams = _Streams("")
        self.assertEqual(self.aq.serve(Unreadable(OSError), streams.stdout, streams.stderr, worker=self.worker), 0)
        self.assertEqual((streams.stdout.getvalue(), streams.err), ("", unreadable))
        closed = io.BytesIO(b'{"id":1,"op":"ping"}\n')
        closed.close()
        streams = _Streams("")
        self.assertEqual(self.aq.serve(closed, streams.stdout, streams.stderr, worker=self.worker), 0)
        self.assertEqual(streams.err,
                         [{"op": None, "code": "unavailable", "reason": "stdin_unreadable", "type": "ValueError"}])
        streams = _Streams('{"id":1,"op":"ping"}\n')
        self.assertEqual(self.aq.serve(streams.stdin, Unwritable(), streams.stderr, worker=self.worker), 0)
        self.assertEqual(streams.err,
                         [{"op": None, "code": "unavailable", "reason": "stdout_unwritable", "type": "OSError"}])
        self.assertNotIn("synthetic", streams.stderr.getvalue())
        # 真实入口：stdin.buffer 读不出
        class Stdin(object):
            buffer = Unreadable(OSError)

        streams = _Streams("")
        with mock.patch.object(sys, "stdin", Stdin()), mock.patch.object(sys, "stdout", streams.stdout), \
                mock.patch.object(sys, "stderr", streams.stderr):
            self.assertEqual(self.aq.main(["serve"]), 0)
        self.assertEqual((streams.stdout.getvalue(), streams.err), ("", unreadable))

    def test_a_dead_diagnostic_stream_does_not_stop_the_worker(self):
        """stderr 中途写不出：诊断行丢弃，请求照常应答到 stdout，读到 EOF 退出 0——诊断是尽力的出口，不能把 worker 带崩。"""

        class DeadAfter(object):
            def __init__(self, limit):
                self.left = limit

            def write(self, text):
                self.left -= 1
                if self.left < 0:
                    raise OSError("synthetic detail: stderr closed")

            def flush(self):
                pass

        streams = _Streams('{"id":1,"op":"nope"}\n{"id":2,"op":"nope"}\n{"id":3,"op":"ping"}\n')
        self.assertEqual(self.aq.serve(streams.stdin, streams.stdout, DeadAfter(1), worker=self.worker), 0)
        self.assertEqual([(line["id"], line["ok"]) for line in streams.out], [(1, False), (2, False), (3, True)])

    def test_non_ascii_titles_survive_the_round_trip(self):
        title = "中文 标题 🌿 \"quoted\" \\ backslash"
        worker = self.aq.Worker(db_path=lambda: self.fx.db_path, artifact_root=str(self.fx.artifacts_dir),
                                home=str(self.fx.home), env={})
        frames = [{"id": 1, "op": "open_scope", "generation": 1, "scope": dict(PROJECT),
                   "sessions": [{"sessionId": self.fx.sessions["alpha-main"], "title": title, "archived": False}]},
                  {"id": 2, "op": "sessions", "generation": 1},
                  {"id": 3, "op": "list", "generation": 1, "filter": {"query": "REPORT"}}]
        code, streams = self.run_serve("".join(json.dumps(frame, ensure_ascii=False) + "\n" for frame in frames), worker)
        self.assertEqual(code, 0)
        out = streams.out
        self.assertTrue(all(line["ok"] for line in out), out)
        self.assertEqual(out[1]["items"][0]["title"], title)
        self.assertEqual([item["name"] for item in out[2]["items"]], ["report.md"])
        self.assertEqual(streams.err, [])
        self.assertNotIn(str(self.fx.home), streams.stdout.getvalue())

    def test_main_serve_reads_stdin_and_exits_cleanly(self):
        streams = _Streams('{"id":1,"op":"ping"}\n')
        with mock.patch.object(sys, "stdin", streams.text_stdin), mock.patch.object(sys, "stdout", streams.stdout), \
                mock.patch.object(sys, "stderr", streams.stderr):
            code = self.aq.main(["serve"])
        self.assertEqual(code, 0)
        self.assertEqual(streams.out, [{"id": 1, "ok": True, "v": 1, "py": "%d.%d" % sys.version_info[:2]}])

    def test_main_only_accepts_serve(self):
        streams = _Streams("")
        for args in ([], ["list"], ["serve", "extra"], ["SERVE"], ["--help"]):
            with self.subTest(args=args), mock.patch.object(sys, "stdin", streams.stdin), \
                    mock.patch.object(sys, "stdout", streams.stdout), mock.patch.object(sys, "stderr", streams.stderr):
                self.assertEqual(self.aq.main(args), 2)
        self.assertEqual(streams.stdout.getvalue(), "")
        self.assertIn("usage: assets_query.py serve", streams.stderr.getvalue())


class SubprocessTests(unittest.TestCase):
    """真实子进程：入口、编码与退出码。环境只保留解释器启动必需的键，HOME 与 USERPROFILE 一并指向合成 HOME。"""

    @classmethod
    def setUpClass(cls):
        cls.aq, cls.fxm = load_modules("serve-subprocess")
        import token_pricing as _pricing
        cls._pricing_refresh = mock.patch.object(_pricing, "start_refresh", return_value=None)
        cls._pricing_refresh.start()

    @classmethod
    def tearDownClass(cls):
        cls._pricing_refresh.stop()
        super().tearDownClass()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="zusage-assets-serve-")
        self.addCleanup(self.tmp.cleanup)
        self.fx = self.fxm.build_default(self.tmp.name)
        self.fx.close()                                    # 子进程只读打开：父进程先放手（Windows 上会占着文件）
        self.env = {key: os.environ[key] for key in KEEP_ENV if key in os.environ}
        self.env.update({"HOME": str(self.fx.home), "USERPROFILE": str(self.fx.home),
                         "ZCODE_SESSION_DB_PATH": str(self.fx.db_path),
                         "ZCODE_STORAGE_DIR": str(self.fx.home / ".zcode"), "PYTHONDONTWRITEBYTECODE": "1"})

    def run_worker(self, payload, args=("serve",)):
        options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
        process = subprocess.Popen([sys.executable, "-B", str(MODULE)] + list(args), stdin=subprocess.PIPE,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=self.env, cwd=self.tmp.name,
                                   **options)
        stdout, stderr = process.communicate(payload)
        return process.returncode, stdout.decode("utf-8"), stderr.decode("utf-8")

    def test_round_trip_through_the_real_entry_point(self):
        title = "中文 标题 🌿"
        frames = [{"id": 1, "op": "ping"},
                  {"id": 2, "op": "open_scope", "generation": 1, "scope": dict(PROJECT),
                   "sessions": [{"sessionId": self.fx.sessions["alpha-main"], "title": title, "archived": False}]},
                  {"id": 3, "op": "sessions", "generation": 1},
                  {"id": 4, "op": "list", "generation": 1}]
        sent = [json.dumps(frame, ensure_ascii=False) for frame in frames] + ['{"id":5,"op":']   # 末行截断的 JSON
        payload = "".join(line + "\n" for line in sent).encode("utf-8")
        code, stdout, stderr = self.run_worker(payload)
        self.assertEqual(code, 0, stderr)
        # stderr 只有失败帧的一行脱敏诊断（op 取不到时为 null），不带帧内容
        self.assertEqual([json.loads(line) for line in stderr.splitlines()],
                         [{"op": None, "code": "invalid_input", "reason": "invalid_json", "type": None}])
        lines = stdout.splitlines()
        self.assertEqual(len(lines), len(sent))
        first = json.loads(lines[0])
        self.assertEqual((first["id"], first["ok"], first["v"]), (1, True, 1))
        self.assertRegex(first["py"], r"^\d+\.\d+$")
        opened = json.loads(lines[1])
        self.assertTrue(opened["ok"], opened)
        self.assertEqual(opened["status"], "ready")
        self.assertEqual(json.loads(lines[2])["items"][0]["title"], title)
        listed = json.loads(lines[3])
        self.assertIn("report.md", [item["name"] for item in listed["items"]])
        self.assertEqual(json.loads(lines[4])["error"]["reason"], "invalid_json")
        for needle in (str(self.fx.home), "zcode-artifact://", "/synthetic/home/projects"):
            self.assertNotIn(needle, stdout)

    def test_oversized_line_is_discarded_and_the_worker_keeps_serving(self):
        payload = b"x" * (self.aq.MAX_OPEN_BYTES + 100) + b"\n" + b'{"id":1,"op":"ping"}\n'
        code, stdout, stderr = self.run_worker(payload)
        self.assertEqual(code, 0, stderr)
        lines = stdout.splitlines()
        self.assertEqual(len(lines), 2, stdout[-200:])
        self.assertEqual(json.loads(lines[0])["error"], {"code": "invalid_input", "reason": "request_too_large"})
        self.assertEqual(json.loads(lines[1])["id"], 1)
        self.assertTrue(json.loads(lines[1])["ok"])
        self.assertEqual([json.loads(line)["reason"] for line in stderr.splitlines()], ["request_too_large"])

    def test_framing_through_the_real_entry_point_is_lf_only(self):
        """真实入口的 stdin 按字节读入、只按 LF 分帧：CRLF 行尾的两帧都是合法请求，单独的 CR 不拆帧。"""
        code, stdout, stderr = self.run_worker(b'{"id":1,"op":"ping"}\r\n{"id":2,"op":"ping"}\n')
        self.assertEqual(code, 0, stderr)
        self.assertEqual([(json.loads(line)["id"], json.loads(line)["ok"]) for line in stdout.splitlines()],
                         [(1, True), (2, True)])
        code, stdout, stderr = self.run_worker(b'{"id":1,"op":"ping"}\r{"id":2,"op":"ping"}\n')
        self.assertEqual((code, len(stdout.splitlines())), (0, 1))
        self.assertEqual(json.loads(stdout.splitlines()[0])["error"]["reason"], "invalid_json")

    def test_usage_is_rejected(self):
        code, stdout, stderr = self.run_worker(b"", args=())
        self.assertEqual((code, stdout), (2, ""))
        self.assertIn("usage: assets_query.py serve", stderr)


if __name__ == "__main__":
    unittest.main()
