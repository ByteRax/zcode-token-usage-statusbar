#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SQLite 只读连接 URI 契约：库路径含 URI 保留字符（# / %）时仍打开目标库、目录里不新建文件。

背景：usage-detail 的 `_ud_open` 先修过（路径含 # 时经 `Path.as_uri()` 正确只读打开），但
`_tool_usage_open`、主链 `_open_ro`、`token_rate.open_db` 仍是手拼 `"file:" + as_posix()`，
随后 pet-events 照着旧拼法又写了一遍——同根因复发。手拼时路径里的 `#` 截断 URI 并丢掉
`mode=ro`（打开或新建另一个库；主链靠回退普通连接才看似正常，并在父目录留下 0 字节文件），
`%` 后跟两位十六进制被当成转义（误报 db_locked）。

本文件对六个只读入口逐个验证：在含保留字符的目录里读到的必须是目标库，传给 `sqlite3.connect`
的 URI 必须是 `Path.as_uri()` 形状，且目录文件集前后不变；外加静态守护——运行链 .py 不得再出现
手拼 `file:` 前缀的字符串字面量。

运行：python3 -B -m unittest tests/test_ro_db_uri.py
"""
import ast
import importlib.util
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[1]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

import zusage  # noqa: E402
from tests.helpers.py_test_support import load_module  # noqa: E402

PLUGIN = REPO / "plugins" / "zcode-token-usage-statusbar"

# 目录名 / 库文件名：空格 + #（usage-detail 先例形状）、%41（合法转义序列）、中文 + 空格 + 孤立 %
CASES = (("proj #1 (test)", "db#main.sqlite"), ("pct %41", "db.sqlite"), ("用量 100%", "db.sqlite"))

SCHEMA = """
create table model_usage (id text primary key, session_id text, provider_id text, model_id text,
  query_source text, status text, started_at integer, completed_at integer, first_token_at integer,
  input_tokens integer, output_tokens integer, cache_read_input_tokens integer default 0, turn_id text);
create table turn_usage (session_id text, turn_id text, status text, started_at integer, first_token_at integer,
  completed_at integer, duration_ms integer, tool_call_count integer, input_tokens integer, output_tokens integer,
  cancelled_by_user integer, context_exceeded integer, error_type text, user_message_id text,
  primary key (session_id, turn_id));
create table session_target (session_id text primary key, target_id text, objective text, status text,
  time_created integer, time_updated integer);
"""

# 会改变库解析的环境变量：装载 token_rate / zusage 相关判定前剥掉，不触碰执行者的真实库与配置
ISOLATED_ENV = ("ZCODE_USAGE_DB", "ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB", "ZCODE_DATA_BASE_DIR",
                "ZCODE_SESSION_ID", "CLAUDE_SESSION_ID", "ZUSAGE_RATE_STATE_FILE", "ZUSAGE_PLUGIN_RUNTIME")


def files_under(root):
    return sorted(str(p.relative_to(root)) for p in root.rglob("*") if p.is_file())


class RoDbUriMatrixTests(unittest.TestCase):
    """六个只读入口 × 三种保留字符路径。"""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="zusage-ro-uri-")
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()

    def make_db(self, folder_name, file_name):
        folder = self.base / folder_name
        folder.mkdir()
        db = folder / file_name
        con = sqlite3.connect(str(db))
        con.executescript(SCHEMA)
        con.execute("insert into model_usage values ('r1','s','p','m','main_turn','completed',1,2,1,10,5,0,'t')")
        con.commit()
        con.close()
        return db

    def assertTargetDbOpened(self, con):
        self.assertIsNotNone(con, "应打开目标库而不是回退/放弃")
        try:
            self.assertEqual(con.execute("select count(*) from model_usage").fetchone()[0], 1)
        finally:
            con.close()

    def test_ro_db_uri_is_percent_encoded_absolute_file_uri(self):
        for folder_name, file_name in CASES:
            with self.subTest(folder=folder_name, file=file_name):
                db = self.make_db(folder_name, file_name)
                uri = zusage._ro_db_uri(db)
                self.assertEqual(uri, db.resolve().as_uri() + "?mode=ro")
                self.assertTrue(uri.startswith("file:///"), uri)
        # 相对路径先取绝对路径，同样表达成 file URI（切到库所在目录再传裸文件名：跨盘符时没有相对写法）
        db = self.base / CASES[0][0] / CASES[0][1]
        cwd = os.getcwd()
        try:
            os.chdir(db.parent)
            self.assertEqual(zusage._ro_db_uri(db.name), db.resolve().as_uri() + "?mode=ro")
        finally:
            os.chdir(cwd)

    def test_main_chain_connect_opens_target_db_readonly_without_stray_file(self):
        # 主链有「ro 失败退回普通连接」的回退：结果看似正常，但回退连接可能触发 WAL 恢复写库，
        # 且被截断的那次打开已在父目录留下 0 字节文件——必须断言走的是目标库的 ro URI
        for folder_name, file_name in CASES:
            with self.subTest(folder=folder_name, file=file_name):
                db = self.make_db(folder_name, file_name)
                before = files_under(self.base)
                with mock.patch.object(zusage, "zcode_db_path", return_value=db), \
                        mock.patch.object(zusage.sqlite3, "connect", wraps=sqlite3.connect) as spy:
                    con = zusage.connect()
                self.assertTargetDbOpened(con)
                self.assertEqual([c.args[0] for c in spy.call_args_list], [db.resolve().as_uri() + "?mode=ro"])
                self.assertEqual(files_under(self.base), before, "只读打开不能新建文件")

    def test_usage_detail_open_opens_target_db_readonly(self):
        for folder_name, file_name in CASES:
            with self.subTest(folder=folder_name, file=file_name):
                db = self.make_db(folder_name, file_name)
                before = files_under(self.base)
                with mock.patch.object(zusage, "zcode_db_path", return_value=db), \
                        mock.patch.object(zusage.sqlite3, "connect", wraps=sqlite3.connect) as spy:
                    con, err = zusage._ud_open()
                self.assertIsNone(err)
                self.assertTargetDbOpened(con)
                self.assertEqual([c.args[0] for c in spy.call_args_list], [db.resolve().as_uri() + "?mode=ro"])
                self.assertEqual(files_under(self.base), before, "只读打开不能新建文件")

    def test_tool_usage_open_opens_target_db_readonly(self):
        # 旧拼法下 # 路径会「成功」打开被截断的另一个空库（后续查询才报缺表），%41 路径误报 db_locked
        for folder_name, file_name in CASES:
            with self.subTest(folder=folder_name, file=file_name):
                db = self.make_db(folder_name, file_name)
                before = files_under(self.base)
                with mock.patch.object(zusage, "zcode_db_path", return_value=db), \
                        mock.patch.object(zusage.sqlite3, "connect", wraps=sqlite3.connect) as spy:
                    con, err = zusage._tool_usage_open()
                self.assertIsNone(err, err)
                self.assertTargetDbOpened(con)
                self.assertEqual([c.args[0] for c in spy.call_args_list], [db.resolve().as_uri() + "?mode=ro"])
                self.assertEqual(files_under(self.base), before, "只读打开不能新建文件")

    def test_pet_events_open_ro_opens_target_db_readonly(self):
        for folder_name, file_name in CASES:
            with self.subTest(folder=folder_name, file=file_name):
                db = self.make_db(folder_name, file_name)
                before = files_under(self.base)
                with mock.patch.object(zusage.sqlite3, "connect", wraps=sqlite3.connect) as spy:
                    con, err = zusage._pet_events_open_ro(str(db))
                self.assertIsNone(err, err)
                self.assertTargetDbOpened(con)
                self.assertEqual([c.args[0] for c in spy.call_args_list], [db.resolve().as_uri() + "?mode=ro"])
                self.assertEqual(files_under(self.base), before, "只读打开不能新建文件")

    def test_token_rate_open_db_opens_target_db_readonly(self):
        # token_rate 是单文件部署，内联同款；旧拼法下 # 路径返回一个空库连接（调用方才撞 no such table）
        env = {k: v for k, v in os.environ.items() if k not in ISOLATED_ENV}
        env["HOME"] = env["USERPROFILE"] = str(self.base)
        with mock.patch.dict(os.environ, env, clear=True):
            mod = load_module("token_rate_ro_uri", REPO / "token_rate.py")
        for folder_name, file_name in CASES:
            with self.subTest(folder=folder_name, file=file_name):
                db = self.make_db(folder_name, file_name)
                before = files_under(self.base)
                with mock.patch.object(mod, "DB_PATH", str(db)), \
                        mock.patch.object(mod.sqlite3, "connect", wraps=sqlite3.connect) as spy:
                    con = mod.open_db()
                self.assertTargetDbOpened(con)
                self.assertEqual([c.args[0] for c in spy.call_args_list], [db.resolve().as_uri() + "?mode=ro"])
                self.assertEqual(files_under(self.base), before, "只读打开不能新建文件")
    def test_assets_query_scope_opens_target_db_readonly(self):
        # 会话资源中心的数据层（插件目录的 assets_query.py）经 zusage._open_ro_strict 打开；库路径来自注入的解析函数。
        # 库是会话资源的合成夹具（schema 与本文件上面的不同），放在含保留字符的目录里：登记范围时读到的必须是目标库
        saved = list(sys.path)
        try:
            aq = load_module("assets_query_ro_uri", PLUGIN / "assets_query.py")
            fxm = load_module("session_assets_fixture_ro_uri", REPO / "tests" / "helpers" / "session_assets_fixture.py")
        finally:
            sys.path[:] = saved
        for folder_name, _file_name in CASES:
            with self.subTest(folder=folder_name):
                fx = fxm.build_default(str(self.base / folder_name))
                db = fx.db_path
                fx.close()
                before = files_under(self.base)
                worker = aq.Worker(db_path=lambda: db, artifact_root=str(fx.artifacts_dir), home=str(fx.home), env={})
                with mock.patch.object(aq.zusage.sqlite3, "connect", wraps=sqlite3.connect) as spy:
                    opened = worker.handle({"id": 1, "op": "open_scope", "generation": 1,
                                            "scope": {"kind": "project", "host": "zcode", "hostId": "local",
                                                      "projectId": "prj-alpha"},
                                            "sessions": [{"sessionId": fx.sessions["alpha-main"], "title": "t",
                                                          "archived": False}]})
                self.assertTrue(opened["ok"], opened)
                self.assertEqual([c.args[0] for c in spy.call_args_list], [db.resolve().as_uri() + "?mode=ro"])
                listed = worker.handle({"id": 2, "op": "list", "generation": 1})
                self.assertIn("report.md", [item["name"] for item in listed["items"]])
                self.assertEqual(files_under(self.base), before, "只读打开不能新建文件")


def _raw_file_uri_literals(source, label):
    """非 docstring 位置上以 "file:" 开头的字符串字面量（含 f-string 的字面量首段）。"""
    tree = ast.parse(source, filename=label)
    docstrings = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str):
                docstrings.add(id(first.value))
    violations = []
    joined_parts = {id(v) for node in ast.walk(tree) if isinstance(node, ast.JoinedStr) for v in node.values}
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and id(node) not in docstrings and id(node) not in joined_parts \
                and isinstance(node.value, str) and node.value.startswith("file:"):
            violations.append("%s:%d" % (label, node.lineno))
        elif isinstance(node, ast.JoinedStr) and node.values and isinstance(node.values[0], ast.Constant) \
                and isinstance(node.values[0].value, str) and node.values[0].value.startswith("file:"):
            violations.append("%s:%d" % (label, node.lineno))
    return violations


class RawFileUriGuardTests(unittest.TestCase):
    """静态守护：运行链 .py 不得再手拼 `file:` URI（只读 URI 一律经 Path.as_uri()）。"""

    def test_runtime_python_modules_do_not_hand_build_sqlite_file_uris(self):
        spec = importlib.util.spec_from_file_location("sync_plugin_for_uri_guard", REPO / "sync_plugin.py")
        sync_mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(sync_mod)
        files = [REPO / name for name in (*sync_mod.FILES, *sync_mod.PLUGIN_ONLY_FILES) if name.endswith(".py")]
        files += [PLUGIN / name for name in (*sync_mod.FILES, *sync_mod.PLUGIN_ONLY_FILES) if name.endswith(".py")]
        files += sorted((REPO / "plugins" / "workbuddy-token-usage").glob("*.py"))
        files += [REPO / "scripts" / "model_load.py", REPO / "wb_usage.py"]
        violations = []
        for path in files:
            if path.is_file():
                violations.extend(_raw_file_uri_literals(path.read_text(encoding="utf-8"), str(path.relative_to(REPO))))
        self.assertEqual(violations, [], "SQLite 连接 URI 一律经 zusage._ro_db_uri / Path.as_uri()，不要手拼 \"file:\" 前缀")

    def test_guard_detects_the_legacy_forms(self):
        # 负向自检：拼接、f-string、% 格式化三种旧写法都要被抓住；docstring 里的提及与 as_uri 写法不算
        self.assertEqual(_raw_file_uri_literals('x = "file:" + p.as_posix() + "?mode=ro"\n', "mut1"), ["mut1:1"])
        self.assertEqual(_raw_file_uri_literals('x = f"file:{p}?mode=ro"\n', "mut2"), ["mut2:1"])
        self.assertEqual(_raw_file_uri_literals('x = "file:%s?mode=ro" % p\n', "mut3"), ["mut3:1"])
        self.assertEqual(_raw_file_uri_literals('def f(p):\n    """... "file:" + as_posix() ..."""\n    return p.as_uri() + "?mode=ro"\n', "ok1"), [])
        self.assertEqual(_raw_file_uri_literals('x = "profile file: x.db"\n', "ok2"), [])   # 不以 file: 开头的普通文案不算


if __name__ == "__main__":
    unittest.main()
