# -*- coding: utf-8 -*-
"""usage_mcp.py 的 stdio 启动契约：真子进程走一遍 initialize / tools/list。

插件 .mcp.json 由宿主预置的 zcode-python 直接拉起 usage_mcp.py，中间不再有启动器
（issue #486 / PR #487）。守「帧尾 LF、stdout 不含 CR」的端到端用例原先住在已删除的
tests/mcp-launch.test.cjs 里；那条契约属于 usage_mcp.py 自身，这里不经启动器继续守。

Windows 文本模式默认把 \\n 翻成 \\r\\n，宿主按行分帧，帧尾必须保持 LF。POSIX 的文本模式
不翻译，只靠真跑永远咬不到：TEXT_MODE 给子进程换上一个开着 \\n→\\r\\n 翻译的文本
stdout（与 Windows 文本模式同一个后果），再由脚本自己的 reconfigure(newline="\\n")
收尾——把那一行改坏，任何平台都会红。

入站是同一个后果的另一面：宿主按 UTF-8 写帧，而宿主只给工具 shell 与 hooks 的执行环境
注入 PYTHONUTF8，MCP 子进程拿不到这层注入，中文 Windows 的管道 stdin 默认按区域代码页
（GBK）解码——「项目」被读成「椤圭洰」，workspace:<中文关键词> 落到「未找到」分支，而
列出的现有工作区里就有那个目录。UTF-8 环境的机器同样只靠真跑咬不到：LEGACY_STDIN 给
子进程钉一个传统代码页，再由脚本自己的 reconfigure(encoding="utf-8") 收尾。

入口与依赖拷到临时运行目录（带自己的 config.json）再拉起：zusage 的 CONFIG_PATH 就是
脚本目录的 config.json，`--dev` 布局的检出根上若有一份带 hosts.zcode.db_path 的配置，
查库用例会读真实库、启动自愈会读到真实的 asar_path。HOME 也指向临时目录。用量库只碰
这里现建的临时库。

夹具（Session/child_env/RUNTIME/LEGACY_STDIN）按 CV-42 拆到
tests/helpers/usage_mcp_stdio_harness.py，与 test_usage_mcp_takeover.py 共用。
"""
import json
import shutil
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))   # 直跑本文件（python3 tests/test_usage_mcp_stdio.py）时 tests.helpers 也可解析

from tests.helpers.usage_mcp_stdio_harness import (
    LEGACY_STDIN, RUNTIME, Session, child_env)

PLUGIN = REPO / "plugins" / "zcode-token-usage-statusbar"
SERVER = "zusage"
TEXT_MODE = """\
import runpy, sys
sys.stdout = open(sys.stdout.fileno(), "w", encoding="utf-8", newline="\\r\\n", closefd=False)
runpy.run_path(sys.argv[1], run_name="__main__")
"""
# 只有 ZCode 3.19.0 起且预置工具已下载完成的宿主，才给它拉起的子进程注入这个入口。
HOST_PYTHON = shutil.which("zcode-python")
# render_workspace 走到的最小表集（列集与 test_project_usage 的夹具同款）。
USAGE_SCHEMA = """
create table session (id text primary key, title text, parent_id text, project_id text,
  directory text, time_created integer, summary_additions integer, summary_deletions integer,
  summary_files integer);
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


class UsageMcpStdioTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(tempfile.mkdtemp(prefix="usage-mcp-stdio-"))
        self.addCleanup(shutil.rmtree, str(self.home), True)
        self.runtime = self.home / "runtime"
        self.runtime.mkdir()
        for name in RUNTIME:
            shutil.copy2(REPO / name, self.runtime / name)
        (self.runtime / "config.json").write_text('{"pricing": {"fetch": false}}', encoding="utf-8")
        self.server = self.runtime / "usage_mcp.py"
        # 守卫会把锁写进 ZUSAGE_MCP_LOCK_DIR（缺省真实 /tmp）——子进程全部指到临时目录，
        # 不在真机留 zusage-usage-mcp-<runner pid>.lock 残渣
        self.base_env = child_env(self.home)
        self.base_env["ZUSAGE_MCP_LOCK_DIR"] = str(self.home / "locks")
        (self.home / "locks").mkdir()

    def check(self, argv):
        session = Session(argv, self.home, env=self.base_env)
        self.addCleanup(session.stop)
        session.send(jsonrpc="2.0", id=1, method="initialize", params={
            "protocolVersion": "2024-11-05", "capabilities": {},
            "clientInfo": {"name": "stdio-test", "version": "0"}})
        hello = session.response(1)
        session.send(jsonrpc="2.0", method="notifications/initialized")   # 通知不回响应
        session.send(jsonrpc="2.0", id=2, method="tools/list", params={})
        declared = session.response(2)["result"]["tools"]
        tools = [tool["name"] for tool in declared]
        code = session.close()
        raw = bytes(session.raw)
        self.assertEqual(hello["result"]["protocolVersion"], "2024-11-05")
        self.assertEqual(hello["result"]["serverInfo"]["name"], "zcode-token-usage")
        self.assertEqual(tools, ["token_usage"])
        # Foundation P01 基线锁：inputSchema 是 scope/host 参数的唯一机器声明面，
        # 此前无直接断言——改名或漏 enum 会让宿主与调用方在参数校验上漂移。
        schema = declared[0]["inputSchema"]
        self.assertEqual(schema.get("type"), "object")
        self.assertEqual(sorted(schema.get("properties", {})), ["host", "scope"])
        self.assertEqual(schema["properties"]["scope"].get("type"), "string")
        self.assertEqual(schema["properties"]["host"].get("enum"), ["zcode", "workbuddy"])
        self.assertEqual(code, 0)
        self.assertEqual(raw.count(b"\n"), 2, "stdout 只应有两帧响应")
        self.assertTrue(raw.endswith(b"\n"), "最后一帧必须以 LF 收尾")
        self.assertNotIn(b"\r", raw, "stdout 不允许出现 CR 字节（Windows 换行翻译回归）")

    def open_session(self, env=None):
        """完成 initialize 握手的真子进程会话；env 给 None 即 setUp 的 base_env
        （child_env(home) + 临时锁目录）。"""
        session = Session([sys.executable, "-B", str(self.server)], self.home,
                          env=self.base_env if env is None else env)
        self.addCleanup(session.stop)
        session.send(jsonrpc="2.0", id=1, method="initialize", params={
            "protocolVersion": "2024-11-05", "capabilities": {},
            "clientInfo": {"name": "stdio-test", "version": "0"}})
        session.response(1)
        session.send(jsonrpc="2.0", method="notifications/initialized")
        return session

    def test_non_ascii_scope_survives_legacy_stdio_encoding(self):
        """入站帧按区域代码页解码时「项目」被读成「椤圭洰」，workspace:<中文关键词> 落到
        「未找到」分支——而它列出的现有工作区里就有那个目录。"""
        db = self.home / "db.sqlite"
        directory = str(self.home / "我的项目")
        con = sqlite3.connect(str(db))
        try:
            con.executescript(USAGE_SCHEMA)
            con.execute("insert into session (id, title, parent_id, project_id, directory, time_created)"
                        " values ('session_ws_1', 't', NULL, 'proj_ws', ?, 100)", (directory,))
            con.commit()
        finally:
            con.close()
        env = dict(self.base_env)
        env.update(LEGACY_STDIN)
        env["ZCODE_SESSION_DB_PATH"] = str(db)
        session = self.open_session(env)
        session.send(jsonrpc="2.0", id=2, method="tools/call",
                     params={"name": "token_usage", "arguments": {"scope": "workspace:项目"}})
        result = session.response(2)["result"]
        self.assertEqual(session.close(), 0)
        self.assertFalse(result["isError"])
        text = result["content"][0]["text"]
        # 命中分支以标题行起头；未命中分支列出的是「现有工作区」，目录同样出现在正文里。
        self.assertRegex(text, r"\A■ (?:工作区|Workspace) ")
        self.assertIn(directory, text)

    def test_malformed_utf8_frame_is_replaced_not_fatal(self):
        """畸形字节替换成 U+FFFD 后按未知工具名回错；读循环不被击穿，后续请求照常答复。"""
        env = dict(self.base_env)
        env.update(LEGACY_STDIN)
        session = self.open_session(env)
        session.send_raw(b'{"jsonrpc":"2.0","id":2,"method":"tools/call",'
                         b'"params":{"name":"\xff\xfe","arguments":{}}}\n')
        frame = session.response(2)
        self.assertEqual(frame["error"]["code"], -32602)
        self.assertIn("unknown tool", frame["error"]["message"])
        session.send(jsonrpc="2.0", id=3, method="ping", params={})
        self.assertEqual(session.response(3)["result"], {})
        self.assertEqual(session.close(), 0)

    def test_script_boots_under_current_interpreter(self):
        self.check([sys.executable, "-B", str(self.server)])

    def test_frames_stay_lf_when_stdout_translates_newlines(self):
        self.check([sys.executable, "-B", "-c", TEXT_MODE, str(self.server)])

    @unittest.skipUnless(
        HOST_PYTHON, "PATH 上解析不到 zcode-python："
        "只有 ZCode 3.19.0 起且预置工具已下载完成的宿主才注入该入口")
    def test_declared_command_boots_via_host_python(self):
        """按插件 .mcp.json 的原命令串真拉起；环境依赖用例，不是守卫——守卫是上面
        两条加 tests/test_plugin_contract.py 的契约断言。"""
        server = json.loads(
            (PLUGIN / ".mcp.json").read_text(encoding="utf-8"))["mcpServers"][SERVER]
        argv = [server["command"]] + [arg.replace("${ZCODE_PLUGIN_ROOT}", str(PLUGIN))
                                      for arg in server["args"]]
        self.check(argv)


if __name__ == "__main__":
    unittest.main()
