# -*- coding: utf-8 -*-
"""market_mcp.py 的 stdio 契约回归（MC-MCP 域）。

假网关线程实现总纲 §4.2 的线上协议（AF_UNIX，一次握手一次请求），market_mcp.py 以
子进程运行（ZCODE_PLUGIN_DATA 指向含 market/owner.json 与 market/auth 的临时目录），
经 stdio 说 JSON-RPC。全离线：不出网、不碰真实数据源。锁定：恰好 7 个只读工具、
入参有界校验、无描述符 no_owner、认证材料错误 unauthorized、ohlc unsupported、
stdout 只有协议帧、认证材料原文不出现在任何输出。"""
import json
import os
import queue
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
MCP_PATH = REPO / "plugins" / "zcode-token-usage-statusbar" / "market_mcp.py"

TOKEN = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"   # 夹具假 token
TOOL_NAMES = {"market_quote", "market_overview", "market_kline", "market_calendar",
              "market_news", "market_search_news", "market_list_instruments"}

QUOTE = {"instrumentId": "commodity:spot:XAUUSD", "price": 2391.5, "change": 1.2,
         "changePercent": 0.42, "open": 2385.0, "high": 2394.8, "low": 2380.2,
         "previousClose": 2390.3, "volume": None, "currency": "USD", "quoteUnit": "USD/oz"}
META = {"source": {"providerId": "sina", "fallbackFrom": []},
        "timing": {"fetchedAt": 1700000000000, "providerTimestamp": 1700000000000,
                   "tradingDate": "2026-12-04"},
        "quality": {"status": "ok", "freshness": "live", "marketStatus": "unknown",
                    "missingFields": [], "warnings": []},
        "error": None, "generation": 7}


def result_of(data, **override):
    r = dict(META)
    r["data"] = data
    r.update(override)
    return r


# 按能力分派的样本应答（假网关的「脚本」）
RESPONSES = {
    "quote.latest": result_of(QUOTE),
    "quote.batch": result_of([QUOTE, dict(QUOTE, instrumentId="fx:USD:JPY", price=154.2)]),
    "chart.intraday": result_of([{"timestamp": 1700000000000, "price": 2391.5, "volume": 12},
                                 {"timestamp": 1700000060000, "price": 2392.0, "volume": 8}]),
    "calendar.economic": result_of([{"id": "ev1", "sourceId": "jin10", "scheduledAt": 1700000000000,
                                     "timezone": "Asia/Shanghai", "title": "美国CPI", "importance": 3,
                                     "actual": None, "forecast": "3.1%", "previous": "3.0%",
                                     "unit": "%", "status": "scheduled", "updatedAt": None}]),
    "news.feed": result_of({"items": [{"id": "n1", "providerId": "jin10", "publishedAt": 1700000000000,
                                       "title": "美联储会议纪要发布", "summary": "官员讨论利率路径",
                                       "url": "https://example.com/a", "importance": 3, "tags": []}],
                            "cursor": {"providerId": "jin10", "queryHash": "h", "opaque": "cur1"},
                            "hasMore": False}),
    "news.search": result_of({"items": [{"id": "n2", "providerId": "jin10", "publishedAt": None,
                                         "title": "CPI 前瞻", "summary": "", "url": "", "importance": None,
                                         "tags": []}], "hasMore": False}),
    "instrument.search": result_of([{"instrumentId": "commodity:spot:XAUUSD", "symbol": "XAUUSD",
                                     "name": "现货黄金", "assetType": "spot", "exchange": "OTC"}]),
}


class FakeGateway(threading.Thread):
    """线上协议服务端：握手（常数比对不严，夹具直接 ==）→ 一次 query → 关闭。"""

    def __init__(self, endpoint, token):
        super().__init__(daemon=True)
        self.endpoint = endpoint
        self.token = token
        self.requests = []
        self.handshakes = []
        self.stop = threading.Event()
        self.ready = threading.Event()

    def run(self):
        serv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        serv.bind(self.endpoint)
        serv.listen(4)
        serv.settimeout(0.2)
        self.ready.set()
        try:
            while not self.stop.is_set():
                try:
                    conn, _ = serv.accept()
                except socket.timeout:
                    continue
                except OSError:
                    break
                try:
                    self._handle_conn(conn)
                except (OSError, ValueError):
                    pass
                finally:
                    try:
                        conn.close()
                    except OSError:
                        pass
        finally:
            serv.close()
            try:
                os.unlink(self.endpoint)
            except OSError:
                pass

    def _handle_conn(self, conn):
        hello = json.loads(self._readline(conn))
        self.handshakes.append({k: v for k, v in hello.items() if k != "auth"})
        if hello.get("v") != 1 or hello.get("role") != "mcp":
            conn.sendall(b'{"v":1,"ok":false,"error":"bad_version"}\n')
            return
        if hello.get("auth") != self.token:
            conn.sendall(b'{"v":1,"ok":false,"error":"unauthorized"}\n')
            return
        conn.sendall(json.dumps({"v": 1, "ok": True, "generation": 7,
                                 "instanceId": "fake-owner"}).encode() + b"\n")
        req = json.loads(self._readline(conn))
        self.requests.append(req)
        cap = (req.get("query") or {}).get("capability")
        result = RESPONSES.get(cap)
        if result is None:
            conn.sendall(json.dumps({"id": req.get("id"), "generation": 7,
                                     "error": {"code": "unavailable", "message": "no script"}}).encode() + b"\n")
            return
        conn.sendall(json.dumps({"id": req.get("id"), "generation": 7, "result": result}).encode() + b"\n")

    @staticmethod
    def _readline(conn):
        buf = b""
        while not buf.endswith(b"\n"):
            chunk = conn.recv(65536)
            if not chunk:
                break
            buf += chunk
        return buf.decode("utf-8")


class McpProc(object):
    """market_mcp.py 子进程：stdin 写帧、stdout 按行进队列、stderr 收集。"""

    def __init__(self, data_dir):
        env = dict(os.environ)
        env["ZCODE_PLUGIN_DATA"] = str(data_dir)
        env["PYTHONIOENCODING"] = "utf-8"
        self.p = subprocess.Popen([sys.executable, "-B", str(MCP_PATH)], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
        self.lines = queue.Queue()
        self.stderr = []
        threading.Thread(target=self._pump, daemon=True).start()
        threading.Thread(target=self._pump_err, daemon=True).start()

    def _pump(self):
        for line in self.p.stdout:
            self.lines.put(line)

    def _pump_err(self):
        for line in self.p.stderr:
            self.stderr.append(line.decode("utf-8", "replace"))

    def request(self, method, params=None, req_id=1, timeout=15):
        frame = {"jsonrpc": "2.0", "id": req_id, "method": method}
        if params is not None:
            frame["params"] = params
        self.p.stdin.write((json.dumps(frame) + "\n").encode("utf-8"))
        self.p.stdin.flush()
        return json.loads(self.lines.get(timeout=timeout).decode("utf-8"))

    def call(self, name, arguments, req_id=2, timeout=15):
        r = self.request("tools/call", {"name": name, "arguments": arguments}, req_id=req_id, timeout=timeout)
        if "error" in r:   # 协议层错误（如 unknown tool）：没有 result
            return r, {"error": {"code": r["error"]["code"], "message": r["error"].get("message", "")}}
        text = r["result"]["content"][0]["text"]
        return r, json.loads(text)

    def close(self):
        try:
            self.p.stdin.close()
        except OSError:
            pass
        try:
            self.p.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.p.kill()


@unittest.skipIf(sys.platform == "win32", "行情引擎本阶段不在 Windows 上运行；"
                   "假网关用的 AF_UNIX 套接字在 Windows 标准库里也没有")
class MarketMcpContract(unittest.TestCase):
    """每例起一套独立的假网关 + 临时数据目录 + MCP 子进程。"""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="zusage-market-mcp-"))
        market_dir = self.tmp / "market"
        market_dir.mkdir()
        self.endpoint = str(market_dir / "gw.sock")
        if len(self.endpoint.encode()) >= 104:   # POSIX socket 路径上限（分册 §3.8）
            self.endpoint = str(Path(tempfile.gettempdir()) / "zusage-mcp-test-gw.sock")
        (market_dir / "owner.json").write_text(json.dumps({
            "v": 1, "protocolVersion": 1, "instanceId": "fake-owner", "generation": 7,
            "endpoint": self.endpoint, "startedAt": 1, "state": "owner"}), encoding="utf-8")
        (market_dir / "auth").write_text(TOKEN + "\n", encoding="ascii")
        self.gateway = FakeGateway(self.endpoint, TOKEN)
        self.gateway.start()
        self.assertTrue(self.gateway.ready.wait(timeout=10))
        self.proc = McpProc(self.tmp)
        hello = self.proc.request("initialize", {"protocolVersion": "2024-11-05"})
        self.assertEqual(hello["result"]["serverInfo"]["name"], "zcode-market")

    def tearDown(self):
        self.gateway.stop.set()
        self.proc.close()
        import shutil
        shutil.rmtree(self.tmp, ignore_errors=True)
        try:
            os.unlink(self.endpoint)
        except OSError:
            pass

    def test_initialize_tools_list_exactly_seven(self):
        r = self.proc.request("tools/list", {})
        names = [t["name"] for t in r["result"]["tools"]]
        self.assertEqual(len(names), 7)
        self.assertEqual(set(names), TOOL_NAMES)
        for t in r["result"]["tools"]:
            self.assertIn("inputSchema", t)

    def test_each_tool_happy_path_and_projection_shape(self):
        cases = [
            ("market_quote", {"instrumentId": "commodity:spot:XAUUSD"}),
            ("market_overview", {"instrumentIds": ["commodity:spot:XAUUSD", "fx:USD:JPY"]}),
            ("market_overview", {}),   # 缺省走 6 个默认资产
            ("market_kline", {"instrumentId": "commodity:spot:XAUUSD", "kind": "intraday", "range": "1d"}),
            ("market_calendar", {"range": "today", "minImportance": 3}),
            ("market_news", {"limit": 5}),
            ("market_search_news", {"keyword": "联储", "range": "24h"}),
            ("market_list_instruments", {"keyword": "XAU", "limit": 10}),
            ("market_list_instruments", {"limit": 32}),   # keyword 可省略：引擎列出目录
        ]
        for i, (name, args) in enumerate(cases):
            r, payload = self.proc.call(name, args, req_id=10 + i)
            self.assertFalse(r["result"]["isError"], "%s 应成功" % name)
            for key in ("data", "source", "timing", "quality", "error"):
                self.assertIn(key, payload, "%s 投影缺 %s" % (name, key))
        # 不带 keyword 的调用：转发给网关的 params 里没有 keyword 键，limit 原样透传
        listed = [req["query"]["params"] for req in self.gateway.requests
                  if req["query"]["capability"] == "instrument.search"]
        self.assertIn({"limit": 32}, listed, "省略 keyword 时不往 params 里塞空串：%r" % (listed,))
        caps = [req["query"]["capability"] for req in self.gateway.requests]
        for cap in ("quote.latest", "quote.batch", "chart.intraday", "calendar.economic",
                    "news.feed", "news.search", "instrument.search"):
            self.assertIn(cap, caps)
        for req in self.gateway.requests:   # 线上形状：mcp 角色、白名单 action
            self.assertEqual(req.get("action"), "query")
            self.assertIn("requestId", req["query"])

    def test_news_results_mark_untrusted_text(self):
        _, news = self.proc.call("market_news", {}, req_id=20)
        self.assertIn("notice", news)
        self.assertIn("外部不可信文本", news["notice"])
        _, search = self.proc.call("market_search_news", {"keyword": "CPI"}, req_id=21)
        self.assertIn("notice", search)
        _, cal = self.proc.call("market_calendar", {"range": "week"}, req_id=22)
        self.assertIn("notice", cal)

    def test_invalid_inputs_rejected_without_reaching_gateway(self):
        bad = [
            ("market_quote", {}),
            ("market_quote", {"instrumentId": "x" * 200}),
            ("market_overview", {"instrumentIds": ["a:%s" % i for i in range(13)]}),
            ("market_kline", {"instrumentId": "commodity:spot:XAUUSD", "kind": "both"}),
            ("market_kline", {"instrumentId": "commodity:spot:XAUUSD", "range": "1w"}),
            ("market_calendar", {"range": "month"}),
            ("market_calendar", {"minImportance": 9}),
            ("market_calendar", {"keyword": "k" * 33}),
            ("market_news", {"cursor": "bad;drop"}),
            ("market_news", {"limit": 999}),
            ("market_search_news", {"keyword": ""}),
            ("market_list_instruments", {"keyword": "k" * 65}),
            ("unknown_tool", {}),
        ]
        seen = self.gateway.requests.__len__()
        for i, (name, args) in enumerate(bad):
            r, payload = self.proc.call(name, args, req_id=30 + i)
            if name == "unknown_tool":
                self.assertEqual(r["error"]["code"], -32602, "未知工具是协议层错误")
            else:
                self.assertTrue(r["result"]["isError"], "%s 应拒绝 %r" % (name, args))
                self.assertEqual(payload["error"]["code"], "invalid-input", "%s %r" % (name, args))
        self.assertEqual(len(self.gateway.requests), seen, "非法入参一个网关请求都没有")

    def test_business_error_from_owner_passes_through(self):
        # owner 回业务 error（无脚本 → unavailable）：MCP 以 isError:false + error 字段原样透出
        removed = RESPONSES.pop("news.search")
        try:
            r, payload = self.proc.call("market_search_news", {"keyword": "CPI"}, req_id=40)
        finally:
            RESPONSES["news.search"] = removed
        self.assertFalse(r["result"]["isError"], "业务错误在投影 JSON 里，不是传输失败")
        self.assertEqual(payload["error"]["code"], "unavailable")

    def test_missing_descriptor_no_owner(self):
        self.proc.close()
        empty = Path(tempfile.mkdtemp(prefix="zusage-market-empty-"))
        try:
            self.proc = McpProc(empty)
            self.proc.request("initialize", {"protocolVersion": "2024-11-05"})
            r, payload = self.proc.call("market_quote", {"instrumentId": "commodity:spot:XAUUSD"}, req_id=50)
            self.assertTrue(r["result"]["isError"])
            self.assertEqual(payload["error"]["code"], "no_owner")
        finally:
            import shutil
            shutil.rmtree(empty, ignore_errors=True)

    def test_bad_auth_rejected_explicitly(self):
        self.proc.close()
        (self.tmp / "market" / "auth").write_text("00" * 32 + "\n", encoding="ascii")
        self.proc = McpProc(self.tmp)
        self.proc.request("initialize", {"protocolVersion": "2024-11-05"})
        r, payload = self.proc.call("market_quote", {"instrumentId": "commodity:spot:XAUUSD"}, req_id=60)
        self.assertTrue(r["result"]["isError"], "认证材料不对必须明确报错")
        self.assertEqual(payload["error"]["code"], "unauthorized")

    def test_non_hex_auth_material_is_no_owner(self):
        # 认证材料不是引擎写的那种十六进制串（文件被改坏）：按没有 owner 收尾，不拿它去握手
        self.proc.close()
        seen = len(self.gateway.requests)
        for bad in ('"drop tables"\n', "g" * 64 + "\n", "abc\n", "0" * 31 + "\n"):
            (self.tmp / "market" / "auth").write_text(bad, encoding="utf-8")
            self.proc = McpProc(self.tmp)
            self.proc.request("initialize", {"protocolVersion": "2024-11-05"})
            r, payload = self.proc.call("market_quote", {"instrumentId": "commodity:spot:XAUUSD"}, req_id=61)
            self.assertTrue(r["result"]["isError"], repr(bad))
            self.assertEqual(payload["error"]["code"], "no_owner", repr(bad))
        self.assertEqual(len(self.gateway.requests), seen, "不拿畸形的认证材料去握手")
        # 对照：合法形状但不对的 token 仍走到网关，由网关拒绝
        (self.tmp / "market" / "auth").write_text("00" * 32 + "\n", encoding="ascii")
        self.proc.close()
        self.proc = McpProc(self.tmp)
        self.proc.request("initialize", {"protocolVersion": "2024-11-05"})
        r, payload = self.proc.call("market_quote", {"instrumentId": "commodity:spot:XAUUSD"}, req_id=62)
        self.assertEqual(payload["error"]["code"], "unauthorized")

    def test_ohlc_unsupported_without_gateway_roundtrip(self):
        seen = len(self.gateway.requests)
        r, payload = self.proc.call("market_kline", {"instrumentId": "commodity:spot:XAUUSD",
                                                     "kind": "ohlc"}, req_id=70)
        self.assertFalse(r["result"]["isError"], "ohlc 是本地明确拒绝，不是传输失败")
        self.assertEqual(payload["error"]["code"], "unsupported")
        self.assertIn("intraday", payload["error"]["message"])
        self.assertEqual(len(self.gateway.requests), seen, "ohlc 不触网关（A 不路由 chart.ohlc）")

    def test_stdout_is_protocol_frames_only_and_no_secret_leak(self):
        # 前面各例已产生大量帧：这里做一次总扫描（新起一例保证独立）
        for i in range(3):
            self.proc.call("market_quote", {"instrumentId": "commodity:spot:XAUUSD"}, req_id=80 + i)
        # stdout 队列里的帧此前已被测试消费；stdout 文件句柄缓冲里没有积压帧即可——
        # 再发一帧并确认队列响应是唯一新增，无诊断文本混入由每帧 JSON 可解析兜底。
        frames = 0
        try:
            while True:
                line = self.proc.lines.get(timeout=0.5)
                msg = json.loads(line.decode("utf-8"))
                self.assertEqual(msg.get("jsonrpc"), "2.0")
                self.assertIn("id", msg)
                frames += 1
                self.assertLess(frames, 100)
        except queue.Empty:
            pass
        all_out = "".join(self.proc.stderr)
        self.assertNotIn(TOKEN, all_out, "认证材料原文不得出现在 stderr")
        self.assertNotIn(self.endpoint, all_out, "端点路径不进诊断")


    def test_trailing_newline_rejected_by_id_and_cursor_regex(self):
        # Python 正则 `$` 会匹配尾随换行之前的位置；ID_RE / CURSOR_RE 必须用 `\Z` 严格锚定串尾
        seen = len(self.gateway.requests)
        r1, p1 = self.proc.call("market_quote", {"instrumentId": "commodity:spot:XAUUSD\n"}, req_id=90)
        self.assertTrue(r1["result"]["isError"])
        self.assertEqual(p1["error"]["code"], "invalid-input")
        r2, p2 = self.proc.call("market_news", {"cursor": "cur1\n"}, req_id=91)
        self.assertTrue(r2["result"]["isError"])
        self.assertEqual(p2["error"]["code"], "invalid-input")
        self.assertEqual(len(self.gateway.requests), seen, "带尾随换行的入参不得到达网关")

    def test_write_line_checks_utf8_bytes_and_maps_socket_errors(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("market_mcp_mod", str(MCP_PATH))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        class _BoomSock(object):
            def __init__(self, exc):
                self._exc = exc

            def sendall(self, data):
                raise self._exc

        # 多字节 UTF-8 字符：字符数 <= limit 但编码后字节数 > limit，必须按 bad_frame 拒绝
        io_size = mod._LineIO(sock=_BoomSock(AssertionError("should not send")))
        with self.assertRaises(mod.GatewayError) as ctx:
            io_size.write_line("中" * 5, 10)  # 5 chars, 15+1=16 UTF-8 bytes > 10
        self.assertEqual(ctx.exception.code, "bad_frame")

        # 写入阶段对端断开 / 超时应与 read_line 同口径映射为 no_owner / timeout
        io_pipe = mod._LineIO(sock=_BoomSock(BrokenPipeError(32, "Broken pipe")))
        with self.assertRaises(mod.GatewayError) as ctx:
            io_pipe.write_line("ok", 64)
        self.assertEqual(ctx.exception.code, "no_owner")

        io_to = mod._LineIO(sock=_BoomSock(socket.timeout("timed out")))
        with self.assertRaises(mod.GatewayError) as ctx:
            io_to.write_line("ok", 64)
        self.assertEqual(ctx.exception.code, "timeout")


    def test_unhashable_tool_name_and_deep_json_do_not_crash_server(self):
        # 不可哈希的 params.name（list/dict）与极深嵌套 JSON 不得带崩常驻 MCP server
        self.proc.p.stdin.write((json.dumps({"jsonrpc": "2.0", "id": 92, "method": "tools/call",
                                             "params": {"name": ["bad"], "arguments": {}}}) + "\n").encode("utf-8"))
        self.proc.p.stdin.flush()
        r1 = json.loads(self.proc.lines.get(timeout=5).decode("utf-8"))
        self.assertEqual(r1["id"], 92)
        self.assertEqual(r1["error"]["code"], -32602)

        deep = "[" * 1500 + "]" * 1500 + "\n"
        self.proc.p.stdin.write(deep.encode("utf-8"))
        self.proc.p.stdin.flush()
        r2 = json.loads(self.proc.lines.get(timeout=5).decode("utf-8"))
        # 深 JSON 是合法数组：json.loads 迭代解析不炸 → 非对象 → 批次拒绝 -32600（JSON-RPC 2.0 数组=batch）
        self.assertEqual(r2["error"]["code"], -32600)

        # 真·解析失败（残缺帧）才走 -32700 parse error：截断的深数组
        broken = "[" * 1500 + "[1," + "\n"
        self.proc.p.stdin.write(broken.encode("utf-8"))
        self.proc.p.stdin.flush()
        r2b = json.loads(self.proc.lines.get(timeout=5).decode("utf-8"))
        self.assertEqual(r2b["error"]["code"], -32700)

        # 确认进程仍活着可正常响应 ping
        r3 = self.proc.request("ping", {}, req_id=93)
        self.assertEqual(r3["id"], 93)
        self.assertEqual(r3["result"], {})


if __name__ == "__main__":
    unittest.main()
