# -*- coding: utf-8 -*-
"""合成夹具 `tests/helpers/session_assets_fixture.py` 的契约测试。

夹具是会话资源中心数据层的测试输入，它自己必须先可信：镜像宿主 CLI 库的列集与
触发器、覆盖真库里出现过的全部 FilePart 形态、内容全为合成数据且可复现。本文件不读个人数据库；
列集是从宿主 schema 抄录后冻结在这里的期望值，宿主升级改列时这里先红。
"""
import base64
import hashlib
import json
import os
import re
import sqlite3
import string
import struct
import sys
import tempfile
import unittest
import zlib
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

FIXTURE = Path(__file__).resolve().parent / "helpers" / "session_assets_fixture.py"

EXPECTED_COLUMNS = {
    "session": ["id", "project_id", "workspace_id", "parent_id", "slug", "directory", "path", "title", "version",
                "share_url", "summary_additions", "summary_deletions", "summary_files", "summary_diffs", "revert",
                "permission", "time_created", "time_updated", "time_compacting", "time_archived", "task_type",
                "title_source", "title_message_id", "time_title_updated", "trace_id", "time_deleted", "last_outcome",
                "owner_project_path"],
    "message": ["id", "session_id", "time_created", "time_updated", "data", "sequence"],
    "part": ["id", "message_id", "session_id", "time_created", "time_updated", "data", "sequence"],
    "session_purge": ["session_id", "root_id", "operation_id", "retained_artifacts", "workspace_path",
                      "workspace_identity", "state", "owner_project_path"],
}
# 旧代际 CLI 库没有的列：数据层必须靠 `PRAGMA table_info` 探测，不能按列硬取值。
LEGACY_ABSENT_COLUMNS = ("owner_project_path",)
# 四张表上的全部显式索引及其列（`sqlite_autoindex_*` 是各表主键自带的，另计）。
EXPECTED_INDEXES = {
    "message_session_sequence_idx": ("session_id", "sequence", "time_created", "id"),
    "part_message_id_id_idx": ("message_id", "id"),
    "part_session_idx": ("session_id",),
    "part_session_message_sequence_idx": ("session_id", "message_id", "sequence"),
    "message_session_time_created_id_idx": ("session_id", "time_created", "id"),
    "part_message_sequence_idx": ("message_id", "sequence", "time_created", "id"),
    "session_parent_idx": ("parent_id",),
    "session_project_idx": ("project_id",),
    "session_task_type_idx": ("task_type",),
    "session_trace_idx": ("trace_id",),
    "session_workspace_idx": ("workspace_id",),
    "session_purge_root_idx": ("root_id",),
}
EXPECTED_AUTOINDEXES = {"sqlite_autoindex_message_1", "sqlite_autoindex_part_1", "sqlite_autoindex_session_1",
                        "sqlite_autoindex_session_purge_1"}
EXPECTED_TRIGGERS = {
    "message_sequence_autofill", "part_sequence_autofill",
    "session_purge_child_guard", "session_purge_insert_guard", "session_purge_update_guard",
    "session_purge_message_insert", "session_purge_message_update",
    "session_purge_part_insert", "session_purge_part_update",
    "session_purge_reference_message_data_insert", "session_purge_reference_message_data_update",
    "session_purge_reference_part_data_insert", "session_purge_reference_part_data_update",
    "session_purge_reference_session_revert_insert", "session_purge_reference_session_revert_update",
}


def _signature(part):
    """(storageKind, 带 filename, 带 source, 带 sha256, url 形态)——各 FilePart 生产者分支的判别位。
    绝对路径两种写法都认：`/` 开头是夹具里的合成 POSIX 路径，盘符开头是 Windows 上真实临时目录下的路径。
    不能只认 `/`（Windows 的文件引用类用例会被判成 relative），也不能只靠 os.path.isabs（它对 `/` 开头
    的判定随平台与 Python 版本变化）。"""
    meta = part.get("metadata") or {}
    url = part.get("url")
    shape = "none" if not isinstance(url, str) else "artifact" if url.startswith("zcode-artifact://") \
        else "data" if url.startswith("data:") else "file" if url.startswith("file:") \
        else "absolute" if (url.startswith("/") or os.path.isabs(url)) else "relative"
    return (meta.get("storageKind"), "filename" in part, "source" in part, "sha256" in meta, shape)


def _rows(con, sql, root):
    """把行里的夹具根路径归一成占位符——不同临时目录下的两次构建应只差这个前缀。
    行值是 JSON 文本：Windows 路径里的反斜杠在其中已翻倍，裸 root 替换不中，转义写法也要归一；非 ASCII
    的临时目录（中文用户名机器的常态）按原样与 \\u 转义两种写法各备一份。"""
    plain = str(root)
    forms = (plain, json.dumps(plain, ensure_ascii=False)[1:-1], json.dumps(plain)[1:-1])
    out = []
    for row in con.execute(sql):
        def norm(value):
            for form in forms:
                if isinstance(value, str) and form in value:
                    value = value.replace(form, "<root>")
            return value
        out.append(tuple(norm(value) for value in row))
    return out


def _fixture_root_forms(root):
    """夹具根在行值里的三种写法（与 `_rows` 同款）：原样、JSON 非 ASCII 转义、JSON 全转义
    （Windows 路径的反斜杠在其中翻倍，裸 root 替换不中）。"""
    plain = str(root)
    return (plain, json.dumps(plain, ensure_ascii=False)[1:-1], json.dumps(plain)[1:-1])


def _strip_fixture_root(value, root):
    """把行值里的夹具根（三种写法）归一成占位符。夹具根是夹具自己的临时工作区，在 CI runner 上
    恰好落在 HOME 之下（GitHub Actions 的 HOME 就是 /Users/runner、Linux 是 /home/runner，临时目录
    <HOME>/work/_temp）：先归一掉它，剩下的 home 命中才是真实用户路径泄漏。"""
    for form in _fixture_root_forms(root):
        if form in value:
            value = value.replace(form, "<fixture-root>")
    return value


def _scan_user_path_leaks(case, probe, home, root):
    """反泄漏扫描（主用例与 CI runner 形态用例共用同一判定）。"""
    for row in probe:
        for value in row:
            if isinstance(value, str):
                case.assertNotIn(home, _strip_fixture_root(value, root), value)


def _decode_gif_lzw(data, min_code_size):
    """独立的最小 GIF LZW 解码器（按规范另写，与夹具的编码器互为对照）。"""
    clear, end = 1 << min_code_size, (1 << min_code_size) + 1
    table = {i: (i,) for i in range(clear)}
    table[clear] = table[end] = ()
    code_size, next_code = min_code_size + 1, end + 1
    out, acc, bits, pos, previous = [], 0, 0, 0, None
    while pos < len(data) or bits >= code_size:
        while bits < code_size:
            if pos >= len(data):
                return out
            acc |= data[pos] << bits
            pos += 1
            bits += 8
        code = acc & ((1 << code_size) - 1)
        acc >>= code_size
        bits -= code_size
        if code == end:
            break
        if code == clear:
            table = {i: (i,) for i in range(clear)}
            table[clear] = table[end] = ()
            code_size, next_code, previous = min_code_size + 1, end + 1, None
            continue
        entry = table[code] if code in table else previous + previous[:1]      # 码刚分配、表里还没有的那一步
        out.extend(entry)
        if previous is not None and next_code < 4096:
            table[next_code] = previous + entry[:1]
            next_code += 1
            if next_code == (1 << code_size) and code_size < 12:
                code_size += 1
        previous = entry
    return out


class SessionAssetsFixtureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = load_module("session_assets_fixture_under_test", FIXTURE)
        cls.tmp = tempfile.TemporaryDirectory(prefix="zusage-assets-fixture-")
        cls.root = cls.tmp.name
        cls.fx = cls.mod.build_default(cls.root)
        cls.con = sqlite3.connect(str(cls.fx.db_path))

    @classmethod
    def tearDownClass(cls):
        cls.con.close()
        cls.fx.close()
        cls.tmp.cleanup()

    def _columns(self, table, con=None):
        return [row[1] for row in (con or self.con).execute("pragma table_info(%s)" % table)]

    def _file_parts(self, session_name=None):
        sql = "select p.session_id, p.data from part p"
        args = ()
        if session_name is not None:
            sql += " where p.session_id = ?"
            args = (self.fx.sessions[session_name],)
        out = []
        for sid, data in self.con.execute(sql, args):
            try:
                part = json.loads(data)
            except ValueError:
                continue
            if part.get("type") == "file":
                out.append((sid, part))
        return out

    def _entries(self, uri):
        """镜像宿主 reader 的定位方式：会话目录 `readdir` + 条目名包含 artifact id。"""
        match = re.match(r"^zcode-artifact://([^/]+)/(.+)$", uri)
        self.assertIsNotNone(match, uri)
        directory = self.fx.artifacts_dir / self.mod.sanitize_path_segment(match.group(1))
        return sorted(p for p in directory.iterdir() if match.group(2) in p.name)

    def test_schema_mirrors_host_columns_triggers_and_indexes(self):
        for table, columns in EXPECTED_COLUMNS.items():
            with self.subTest(table=table):
                self.assertEqual(self._columns(table), columns)
        objects = self.con.execute("select type, name, tbl_name, sql from sqlite_master").fetchall()
        self.assertEqual({(t, n) for t, n, _tbl, _sql in objects if t == "table"},
                         {("table", name) for name in EXPECTED_COLUMNS})
        self.assertEqual({n for t, n, _tbl, _sql in objects if t == "trigger"}, EXPECTED_TRIGGERS)
        # 索引钉整个集合与各自的列：多一个、少一个、换了列都会红
        explicit = {n: tuple(r[2] for r in self.con.execute("pragma index_info(%s)" % n))
                    for t, n, _tbl, sql in objects if t == "index" and sql is not None}
        self.assertEqual(explicit, EXPECTED_INDEXES)
        self.assertEqual({n for t, n, _tbl, sql in objects if t == "index" and sql is None}, EXPECTED_AUTOINDEXES)

    def test_legacy_schema_variant_drops_only_the_new_columns(self):
        """旧代际库只少新列：触发器、索引与场景数据都不变，数据层的探测逻辑要面对的是同一种内容。"""
        with tempfile.TemporaryDirectory(prefix="zusage-assets-fixture-") as other:
            legacy = self.mod.build_legacy_schema(other)
            try:
                con = sqlite3.connect(str(legacy.db_path))
                for table in ("session", "session_purge"):
                    self.assertEqual(self._columns(table, con), [c for c in EXPECTED_COLUMNS[table] if c not in LEGACY_ABSENT_COLUMNS])
                for table in ("message", "part"):
                    self.assertEqual(self._columns(table, con), EXPECTED_COLUMNS[table])
                triggers = {row[0] for row in con.execute("select name from sqlite_master where type='trigger'")}
                self.assertEqual(triggers, EXPECTED_TRIGGERS)
                self.assertEqual(legacy.sessions, self.fx.sessions)
                self.assertEqual(legacy.uris, self.fx.uris)
                for sql in ("select id, session_id, sequence, data from message order by id",
                            "select id, message_id, session_id, sequence, data from part order by id",
                            "select id, directory, task_type, parent_id, time_deleted from session order by id",
                            "select session_id, state from session_purge order by session_id"):
                    self.assertEqual(_rows(con, sql, other), _rows(self.con, sql, self.root), sql)
                # 列定义不只在尾段：把一个独占一行、逗号在后的中段列也列进去，必须真的被删掉
                middle = "summary_additions"
                with mock.patch.object(self.mod, "_LEGACY_ABSENT_COLUMNS", (middle,) + LEGACY_ABSENT_COLUMNS):
                    ddl = self.mod._legacy_schema()
                probe = sqlite3.connect(":memory:")
                try:
                    probe.executescript(ddl)
                    session_columns = self._columns("session", probe)
                finally:
                    probe.close()
                self.assertEqual([c for c in session_columns if c in (middle,) + LEGACY_ABSENT_COLUMNS], [])
                self.assertEqual(len(session_columns), len(EXPECTED_COLUMNS["session"]) - 1 - len(LEGACY_ABSENT_COLUMNS))
                # 排版认不出的列定义必须报错，而不是静默保留该列
                with mock.patch.object(self.mod, "_SCHEMA",
                                       "create table t (\n  keep text,\n  odd integer not null default 0,\n  last text\n);\n"), \
                        mock.patch.object(self.mod, "_LEGACY_ABSENT_COLUMNS", ("odd",)):
                    with self.assertRaises(ValueError):
                        self.mod._legacy_schema()
            finally:
                con.close()
                legacy.close()

    def test_sequence_autofill_triggers_match_host_behaviour(self):
        rows = self.con.execute(
            "select sequence from message where session_id = ? order by rowid", (self.fx.sessions["alpha-main"],)).fetchall()
        self.assertEqual([r[0] for r in rows], list(range(len(rows))))
        parts = self.con.execute(
            "select sequence from part where message_id = (select id from message where session_id = ?"
            " order by sequence limit 1)", (self.fx.sessions["alpha-main"],)).fetchall()
        self.assertEqual([r[0] for r in parts], [0, 1])

    def test_purge_guards_reject_every_write_path(self):
        """宿主的 `session_purge_*` 触发器逐条兑现：清理中的会话不能再写入，也不能再被别的行引用。"""
        fx = self.fx
        purging = fx.sessions["alpha-purging"]
        live = fx.sessions["alpha-main"]
        artifact_ref = "zcode-artifact://%s/tool-result-x" % purging
        session_insert = ("insert into session (id, project_id, parent_id, slug, directory, title, version,"
                          " time_created, time_updated, revert) values (?, 'p', ?, 's', '/synthetic/x', 't', '0', 1, 1, ?)")
        attempts = [
            ("session_purge_child_guard", session_insert, ("sess_x1", purging, None)),
            ("session_purge_insert_guard", session_insert, (purging, None, None)),
            ("session_purge_update_guard: rename onto a purging id", "update session set id = ? where id = ?", (purging, live)),
            ("session_purge_update_guard: re-parent onto a purging session", "update session set parent_id = ? where id = ?", (purging, live)),
            ("session_purge_message_insert",
             "insert into message (id, session_id, time_created, time_updated, data) values ('msg_x', ?, 1, 1, '{}')", (purging,)),
            ("session_purge_message_update", "update message set time_updated = 2 where session_id = ?", (purging,)),
            ("session_purge_part_insert",
             "insert into part (id, message_id, session_id, time_created, time_updated, data) values ('part_x', 'msg_x', ?, 1, 1, '{}')", (purging,)),
            ("session_purge_part_update", "update part set time_updated = 2 where session_id = ?", (purging,)),
            ("session_purge_reference_part_data_insert",
             "insert into part (id, message_id, session_id, time_created, time_updated, data) values"
             " ('part_ref', (select id from message where session_id = ? order by sequence limit 1), ?, 1, 1, ?)", (live, live, json.dumps({"url": artifact_ref}))),
            ("session_purge_reference_part_data_update",
             "update part set data = ? where id = (select id from part where session_id = ? order by id limit 1)", (json.dumps({"url": artifact_ref}), live)),
            ("session_purge_reference_message_data_insert",
             "insert into message (id, session_id, time_created, time_updated, data) values ('msg_ref', ?, 1, 1, ?)", (live, json.dumps({"x": artifact_ref}))),
            ("session_purge_reference_message_data_update",
             "update message set data = ? where id = (select id from message where session_id = ? order by sequence limit 1)", (json.dumps({"x": artifact_ref}), live)),
            ("session_purge_reference_session_revert_insert", session_insert, ("sess_x3", None, artifact_ref)),
            ("session_purge_reference_session_revert_update", "update session set revert = ? where id = ?", (artifact_ref, live)),
        ]
        try:
            for trigger, sql, args in attempts:
                with self.subTest(trigger=trigger):
                    with self.assertRaises(sqlite3.IntegrityError) as raised:
                        self.con.execute(sql, args)
                    self.assertIn("session-data.deleting", str(raised.exception))
            # 反向对照：引用一个存活会话的 artifact、以及不动 data / revert 的更新都不被拦
            self.con.execute(session_insert, ("sess_ok_ref", None, "zcode-artifact://%s/tool-result-y" % live))
            self.con.execute("update session set title = 'renamed' where id = ?", (live,))
            self.con.execute("update message set time_updated = 3 where session_id = ?", (live,))
            self.assertIsNone(self.con.execute("select id from session where id = 'sess_x1'").fetchone())
        finally:
            self.con.rollback()

    def test_reference_guards_apply_only_while_a_purge_is_deleting(self):
        """引用类守卫只对 `state = 'deleting'` 生效（宿主语义）：已标记 `deleted` 的会话不再拦新引用。"""
        fx = self.fx
        gone = fx.sessions["alpha-no-usage"]
        live = fx.sessions["alpha-main"]
        try:
            self.con.execute(
                "insert into session_purge (session_id, root_id, operation_id, retained_artifacts, workspace_path,"
                " workspace_identity, state) values (?, ?, 'op', '[]', '/synthetic/x', null, 'deleted')", (gone, gone))
            self.con.execute(
                "insert into part (id, message_id, session_id, time_created, time_updated, data) values"
                " ('part_after_deleted', (select id from message where session_id = ? order by sequence limit 1), ?, 1, 1, ?)",
                (live, live, json.dumps({"url": "zcode-artifact://%s/tool-result-x" % gone})))
            self.assertIsNotNone(self.con.execute("select id from part where id = 'part_after_deleted'").fetchone())
        finally:
            self.con.rollback()

    def test_build_is_deterministic(self):
        """换一个临时目录重建：会话 / 消息 / part 的 id 与归一后的内容逐行一致（跨进程、跨用例可比对）。"""
        with tempfile.TemporaryDirectory(prefix="zusage-assets-fixture-") as other:
            fx2 = self.mod.build_default(other)
            try:
                con2 = sqlite3.connect(str(fx2.db_path))
                self.assertEqual(fx2.sessions, self.fx.sessions)
                self.assertEqual(fx2.uris, self.fx.uris)
                self.assertEqual(sorted(fx2.files), sorted(self.fx.files))
                self.assertEqual(sorted(fx2.links), sorted(self.fx.links))
                self.assertEqual(sorted(fx2.dups), sorted(self.fx.dups))
                self.assertEqual(fx2.caps, self.fx.caps)
                for sql in ("select id, session_id, sequence, data from message order by id",
                            "select id, message_id, session_id, sequence, data from part order by id",
                            "select id, directory, task_type, parent_id, time_deleted from session order by id",
                            "select session_id, state from session_purge order by session_id"):
                    self.assertEqual(_rows(con2, sql, other), _rows(self.con, sql, self.root), sql)
            finally:
                con2.close()
                fx2.close()

    def test_fixture_contains_no_real_user_paths(self):
        home = str(Path.home())
        probe = self.con.execute(
            "select id, project_id, workspace_id, parent_id, slug, directory, path, title, revert, trace_id,"
            " owner_project_path from session").fetchall()
        probe += self.con.execute("select data from part").fetchall()
        probe += self.con.execute("select data from message").fetchall()
        probe += self.con.execute("select workspace_path, workspace_identity, root_id from session_purge").fetchall()
        # 夹具根先归一成占位符再扫描：它落在 HOME 之下的 runner 上（GitHub Actions 的临时目录
        # <HOME>/work/_temp/...）不是泄漏，夹具根之外的 home 命中才算真实用户路径。
        _scan_user_path_leaks(self, probe, home, self.root)
        for (directory,) in self.con.execute("select directory from session"):
            self.assertTrue(directory.startswith("/synthetic/"), directory)
        root = str(Path(self.root).resolve())
        for path in self.fx.files.values():
            self.assertTrue(str(Path(path).resolve()).startswith(root + os.sep), path)
        for link in self.fx.links.values():
            self.assertTrue(str(Path(link).resolve()).startswith(root + os.sep), link)

    def test_runner_temp_path_under_fixture_root_is_not_a_user_path_leak(self):
        """CI 三平台红负例（runner 形态）：GitHub Actions 的 HOME 就是 runner 用户（macOS /Users/runner、
        Linux /home/runner），临时夹具根 <HOME>/work/_temp/zusage-assets-fixture-* 在 HOME 之下。夹具根下的
        路径是夹具自己的合成工作区，扫描不得把它当成真实用户路径泄漏。"""
        for home in ("/Users/runner", "/home/runner"):
            with self.subTest(home=home):
                root = home + "/work/_temp/zusage-assets-fixture-ig4msgyg"
                row = ('{"filename":"notes.txt","url":"%s/work/alpha/notes.txt",'
                       '"source":{"type":"file","path":"%s/work/alpha/notes.txt"}}' % (root, root))
                self.assertIn(home, row)                       # 形态自证：裸扫描（旧判定）必命中
                _scan_user_path_leaks(self, [(row,)], home, root)

    def test_real_user_path_outside_fixture_root_is_still_reported(self):
        """守卫意图保留：夹具根之外的真实用户路径（文档 / 桌面 / 项目目录）必须被抓住。"""
        fixture_root = "/Users/runner/work/_temp/zusage-assets-fixture-ig4msgyg"
        for leaked in ("/Users/someuser/Documents/secret.txt",
                       "/Users/someuser/Desktop/notes.txt",
                       "/Users/someuser/work/real-project/a.py"):
            with self.subTest(path=leaked):
                row = json.dumps({"filename": "leak.txt", "url": leaked})
                with self.assertRaises(AssertionError):
                    _scan_user_path_leaks(self, [(row,)], "/Users/someuser", fixture_root)

    def test_cli_project_id_is_only_a_directory_slug(self):
        """`session.project_id` 只随目录变：同目录取值相同、异目录不同。产品项目归属不在这张库里，
        数据层不得拿它当权威。"""
        slug = dict(self.con.execute("select id, project_id from session"))
        self.assertEqual(slug[self.fx.sessions["alpha-main"]], slug[self.fx.sessions["alpha-child"]])
        self.assertNotEqual(slug[self.fx.sessions["alpha-main"]], slug[self.fx.sessions["beta-main"]])
        # 防御性负例：该列为空的会话照常带着资源，数据层不得因此丢弃它
        self.assertEqual(slug[self.fx.sessions["alpha-empty-project-id"]], "")
        self.assertEqual(len(self._file_parts("alpha-empty-project-id")), 1)

    def test_all_three_real_session_id_forms_are_present(self):
        """真库并存三种会话 id：`sess_<uuid>`、子代理会话 `sess_subagent_agent_<uuid>`、旧版 `session_<32 位十六进制>`。
        三种形态的会话都带着可解析的 artifact，目录名都按同一清洗规则得到。"""
        fx = self.fx
        uuid_tail = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
        modern = [sid for name, sid in fx.sessions.items() if name not in ("alpha-legacy-id", "alpha-child")]
        self.assertTrue(all(re.fullmatch(r"sess_" + uuid_tail, sid) for sid in modern))
        child = fx.sessions["alpha-child"]
        self.assertRegex(child, r"^sess_subagent_agent_" + uuid_tail + r"$")
        child_uri = fx.uris["child-upload"]
        self.assertTrue(child_uri.startswith("zcode-artifact://sess_subagent_agent_"))
        self.assertEqual(len(self._entries(child_uri)), 1)
        self.assertEqual(self._entries(child_uri)[0].parent.name, self.mod.sanitize_path_segment(child))
        legacy = fx.sessions["alpha-legacy-id"]
        self.assertRegex(legacy, r"^session_[0-9a-f]{32}$")
        uri = fx.uris["legacy-id-upload"]
        self.assertTrue(uri.startswith("zcode-artifact://session_"))
        self.assertEqual(len(self._entries(uri)), 1)
        self.assertEqual(self._entries(uri)[0].parent.name, self.mod.sanitize_path_segment(legacy))
        self.assertEqual(len(self._file_parts("alpha-legacy-id")), 1)

    def test_default_scenario_covers_every_observed_signature(self):
        seen = {_signature(part) for _, part in self._file_parts()}
        self.assertEqual(seen, {
            ("artifact", False, False, False, "artifact"),   # 粘贴的图片（含链接 / 多命中两个负例）
            ("artifact", True, True, True, "artifact"),       # 上传、带 source 的 artifact 图片
            ("inline", True, False, False, "absolute"),       # 小文本附件：全文内嵌
            ("inline", True, False, False, "data"),           # 没有 artifact 存储时的回退：data URL 内嵌
            ("inline", True, False, False, "relative"),       # 相对路径 inline
            ("inline", True, True, False, "absolute"),        # 文件引用（含截断）
            ("local_ref", True, True, False, "absolute"),     # 仅元数据
            (None, False, False, False, "file"),              # 负例：没有 storageKind 的 file:// URL
        })
        parts = [part for _, part in self._file_parts()]
        self.assertTrue(any((p.get("metadata") or {}).get("recoverability") == "preview_only" for p in parts))
        self.assertTrue(any((p.get("metadata") or {}).get("recoverability") == "metadata_only" for p in parts))
        # 一条畸形 JSON：数据层不能因为一行坏数据丢掉整个范围
        broken = 0
        for (data,) in self.con.execute("select data from part"):
            try:
                json.loads(data)
            except ValueError:
                broken += 1
        self.assertEqual(broken, 1)
        with self.assertRaises(sqlite3.OperationalError):
            # 宿主的 json_extract 遇到坏行会整条查询报错——数据层必须逐行在 Python 侧解析
            self.con.execute("select count(*) from part where json_extract(data, '$.type') = 'file'").fetchone()

    def test_artifact_image_with_source_carries_image_metadata_and_hash(self):
        """带 `source` 的 artifact 图片：`metadata.image`、`sha256`（原文件哈希）、`artifactUri` 与 `url` 一致。
        粘贴的图片没有 sha256、source、filename。"""
        part = next(p for _, p in self._file_parts("alpha-main") if p["url"] == self.fx.uris["diagram"])
        meta = part["metadata"]
        self.assertEqual(part["mime"], "image/png")
        self.assertEqual(part["source"]["type"], "file")
        self.assertEqual(meta["storageKind"], "artifact")
        self.assertEqual(meta["recoverability"], "provider_ready")
        self.assertEqual(meta["artifactUri"], part["url"])
        self.assertEqual(part["metadata"]["image"], {"maxDimension": 1568, "resized": False,
                                                     "transformedSizeBytes": len(self.mod.tiny_png(4, 4))})   # 真库样本没有宽高
        self.assertEqual(meta["sha256"], "sha256:" + hashlib.sha256(self.mod.tiny_png(4, 4)).hexdigest())
        # 图片上传（签名 2）才带尺寸位；文本上传没有 image 键
        upload = next(p for _, p in self._file_parts("alpha-main") if p["url"] == self.fx.uris["upload-shared"])
        self.assertEqual((upload["metadata"]["image"]["width"], upload["metadata"]["image"]["height"]), (5, 5))
        self.assertEqual((upload["metadata"]["image"]["originalWidth"], upload["metadata"]["image"]["originalHeight"]), (5, 5))
        self.assertFalse(upload["metadata"]["image"]["resized"])
        text_upload = next(p for _, p in self._file_parts("alpha-main") if p["url"] == self.fx.uris["upload-report"])
        self.assertNotIn("image", text_upload["metadata"])
        pasted = next(p for _, p in self._file_parts("alpha-main") if p["url"] == self.fx.uris["paste-a"])
        self.assertNotIn("sha256", pasted["metadata"])
        self.assertNotIn("source", pasted)
        self.assertNotIn("filename", pasted)
        self.assertEqual(pasted["metadata"]["artifactUri"], pasted["url"])
        self.assertTrue(pasted["metadata"]["image"]["width"] == 8 and pasted["metadata"]["image"]["height"] == 6)
        # 未缩放：resized 为假，保存尺寸 = 原尺寸
        self.assertIs(pasted["metadata"]["image"]["resized"], False)
        self.assertEqual((pasted["metadata"]["image"]["originalWidth"], pasted["metadata"]["image"]["originalHeight"]), (8, 6))
        # 被宿主缩放过的保存副本（真库里粘贴与上传图片都有）：resized 为真，保存尺寸不等于原尺寸
        scaled = next(p for _, p in self._file_parts("alpha-main") if p["url"] == self.fx.uris["paste-resized"])
        self.assertIs(scaled["metadata"]["image"]["resized"], True)
        self.assertEqual((scaled["metadata"]["image"]["width"], scaled["metadata"]["image"]["height"]), (4, 3))
        self.assertEqual((scaled["metadata"]["image"]["originalWidth"], scaled["metadata"]["image"]["originalHeight"]), (8, 6))

    def test_inline_attachments_carry_their_content_without_artifact(self):
        inline_data = next(p for _, p in self._file_parts("alpha-main") if str(p["url"]).startswith("data:"))
        self.assertEqual(inline_data["metadata"]["storageKind"], "inline")
        self.assertNotIn("artifactUri", inline_data["metadata"])
        self.assertNotIn("source", inline_data)
        header, _, payload = inline_data["url"].partition(",")
        self.assertTrue(header.startswith("data:text/plain;base64"))
        self.assertEqual(base64.b64decode(payload), b"inline data url attachment\n")
        inline_text = next(p for _, p in self._file_parts("alpha-main")
                           if p["url"] == self.mod.ALPHA_DIR + "/small.txt")
        self.assertEqual(inline_text["metadata"]["storageKind"], "inline")
        self.assertNotIn("source", inline_text)
        self.assertNotIn("startLine", inline_text["metadata"]["preview"])
        self.assertFalse(inline_text["metadata"]["preview"]["truncated"])
        self.assertEqual(inline_text["metadata"]["preview"]["text"], "small text attachment\n")

    def test_small_text_attachments_embed_the_full_text_without_a_source(self):
        """小文本附件：`resolvedInlineTextAttachment` 的形态——没有 `source`、`preview.truncated` 为假、
        `recoverability: provider_ready`、字节数等于全文的 UTF-8 长度；`url` 是宿主的占位符 `attachment.path`，
        用户给相对路径时它就是相对路径（宿主事实 §7 的第 6 类签名）。"""
        small = next(p for _, p in self._file_parts("alpha-main") if p["url"] == self.mod.ALPHA_DIR + "/small.txt")
        relative = next(p for _, p in self._file_parts("alpha-main") if p["url"] == "docs/readme.md")
        self.assertEqual((relative["filename"], relative["mime"]), ("readme.md", "text/plain"))
        for part in (small, relative):
            meta = part["metadata"]
            self.assertEqual((meta["storageKind"], meta["recoverability"]), ("inline", "provider_ready"))
            self.assertIs(meta["preview"]["truncated"], False)
            self.assertNotIn("source", part)
            self.assertEqual(meta["sizeBytes"], len(meta["preview"]["text"].encode("utf-8")))
            self.assertEqual(meta["preview"]["originalBytes"], meta["sizeBytes"])

    def test_local_ref_is_metadata_only_like_the_real_rows(self):
        """`local_ref` 只有元数据：没有内嵌内容、没有原文件哈希。真库样本也没有 `pathReferenceText`
        （现行宿主生产者才写），数据层不能依赖它。"""
        part = next(p for _, p in self._file_parts("alpha-main")
                    if p["metadata"].get("storageKind") == "local_ref")
        meta = part["metadata"]
        self.assertEqual(meta["recoverability"], "metadata_only")
        self.assertNotIn("preview", meta)
        self.assertNotIn("sha256", meta)
        self.assertNotIn("artifactUri", meta)
        self.assertNotIn("pathReferenceText", meta)
        self.assertEqual(part["url"], part["source"]["path"])
        self.assertEqual(part["filename"], "archive.zip")

    def test_same_name_different_content_and_same_content_across_directories(self):
        alpha = [p for _, p in self._file_parts("alpha-main") if "sha256" in p["metadata"]]
        same_name = [p["metadata"]["sha256"] for p in alpha if p["filename"] == "notes.txt"]
        self.assertEqual(len(same_name), 2)
        self.assertNotEqual(same_name[0], same_name[1])      # 同名不同内容：不能按文件名去重
        shared_alpha = next(p for p in alpha if p["filename"] == "shared.png")
        beta = [p for _, p in self._file_parts("beta-main")]
        self.assertEqual(shared_alpha["metadata"]["sha256"], beta[0]["metadata"]["sha256"])
        self.assertNotEqual(shared_alpha["url"], beta[0]["url"])   # 同内容不同会话：不同 artifact

    def test_deleted_fork_child_legacy_workflow_and_other_directory_are_present(self):
        fx = self.fx
        con = self.con
        kind = dict(con.execute("select id, task_type from session"))
        parent = dict(con.execute("select id, parent_id from session"))
        self.assertEqual(kind[fx.sessions["alpha-fork"]], "fork")
        self.assertEqual(parent[fx.sessions["alpha-fork"]], fx.sessions["alpha-main"])
        self.assertEqual(kind[fx.sessions["alpha-child"]], "subagent_child")
        self.assertEqual(parent[fx.sessions["alpha-child"]], fx.sessions["alpha-main"])
        self.assertEqual(kind[fx.sessions["alpha-workflow"]], "workflow_parent")
        self.assertEqual(kind[fx.sessions["alpha-sidechat"]], "selection_side_chat")
        self.assertEqual(parent[fx.sessions["alpha-sidechat"]], fx.sessions["alpha-main"])
        self.assertIsNotNone(con.execute("select time_deleted from session where id = ?", (fx.sessions["alpha-deleted"],)).fetchone()[0])
        self.assertEqual(con.execute("select version from session where id = ?", (fx.sessions["alpha-legacy"],)).fetchone()[0], "0.14.8")
        beta_dir = con.execute("select directory from session where id = ?", (fx.sessions["beta-main"],)).fetchone()[0]
        alpha_dir = con.execute("select directory from session where id = ?", (fx.sessions["alpha-main"],)).fetchone()[0]
        self.assertNotEqual(beta_dir, alpha_dir)
        self.assertEqual(con.execute("select title from session where id = ?", (fx.sessions["beta-same-name"],)).fetchone()[0],
                         con.execute("select title from session where id = ?", (fx.sessions["alpha-main"],)).fetchone()[0])
        self.assertEqual(self._file_parts("alpha-no-usage"), [])
        self.assertEqual(self._file_parts("alpha-sidechat"), [])
        # fork 继承的消息带宿主的 forkOrigin 元数据，引用的是父会话的 artifact
        fork_msg = json.loads(con.execute("select data from message where session_id = ? order by sequence limit 1",
                                          (fx.sessions["alpha-fork"],)).fetchone()[0])
        parent_msg = con.execute("select id from message where session_id = ? order by sequence limit 1",
                                 (fx.sessions["alpha-main"],)).fetchone()[0]
        self.assertEqual(fork_msg["metadata"]["forkOrigin"], {"messageId": parent_msg, "sessionId": fx.sessions["alpha-main"]})
        inherited = [part for _, part in self._file_parts("alpha-fork")]
        self.assertEqual(inherited[0]["url"], fx.uris["paste-a"])
        self.assertNotIn("forkOrigin", inherited[0]["metadata"])

    def test_attachment_containers_are_data_url_text_matching_the_declared_type(self):
        mod = self.mod
        checked = 0
        for label, uri in sorted(self.fx.uris.items()):
            if label in ("broken", "gone", "link-out", "dup-entry"):
                continue
            hits = self._entries(uri)
            self.assertEqual(len(hits), 1, (label, hits))
            body = hits[0].read_bytes()
            self.assertTrue(body.startswith(b"data:"), (label, body[:16]))
            self.assertTrue(hits[0].name.endswith(".txt"))
            header, _, payload = body.partition(b",")
            mime = header[5:].split(b";")[0].decode("ascii")
            decoded = base64.b64decode(payload, validate=True)
            # 有魔数的格式必须与声明一致；纯文本没有魔数，只要求它不带任何图片 / 文档格式的头
            sniffed = mod.sniff_magic(decoded)
            if sniffed is not None:
                self.assertEqual(sniffed, mime, label)
            else:
                self.assertTrue(mime.startswith("text/"), (label, mime))
            checked += 1
        self.assertGreaterEqual(checked, 8)
        # 粘贴图片的条目以 prompt- 开头、文件选择上传以 attachment- 开头（与真库一致）
        self.assertTrue(self._entries(self.fx.uris["paste-a"])[0].name.startswith("prompt-"))
        self.assertTrue(self._entries(self.fx.uris["upload-report"])[0].name.startswith("attachment-"))
        self.assertTrue(self._entries(self.fx.uris["upload-report"])[0].name.endswith(".txt"))

    def test_negative_samples_are_really_negative(self):
        fx = self.fx
        self.assertIsNone(fx.artifact_path("alpha-broken", "gone"))
        path = fx.artifact_path("alpha-broken", "broken")
        self.assertIsNotNone(path)
        decoded = base64.b64decode(path.read_bytes().partition(b",")[2])
        self.assertIsNone(self.mod.sniff_magic(decoded))
        self.assertNotEqual(decoded[:4], b"\x89PNG")
        file_url = next(p for _, p in self._file_parts("alpha-broken") if str(p["url"]).startswith("file:"))
        self.assertEqual(file_url["url"], "file:///etc/passwd")
        if not fx.caps["symlink"]:
            self.skipTest("platform cannot create symlinks")
        link = fx.links["link-out"]
        self.assertTrue(os.path.islink(link))
        self.assertFalse(str(Path(link).resolve()).startswith(str(fx.artifacts_dir.resolve()) + os.sep))
        self.assertEqual(self._entries(fx.uris["link-out"]), [Path(link)])

    def test_duplicate_artifact_entry_is_really_ambiguous(self):
        fx = self.fx
        if not fx.caps["hardlink"]:
            self.skipTest("file system does not support hard links")
        hits = self._entries(fx.uris["dup-entry"])
        self.assertEqual(len(hits), 2)
        for hit in hits:
            self.assertTrue(hit.is_file() and not hit.is_symlink())
        self.assertEqual(hits[0].read_bytes(), hits[1].read_bytes())

    def test_purge_leaves_orphans_and_guards_further_writes(self):
        fx = self.fx
        sid = fx.sessions["alpha-purging"]
        self.assertIsNone(self.con.execute("select id from session where id = ?", (sid,)).fetchone())
        self.assertEqual(self.con.execute("select state from session_purge where session_id = ?", (sid,)).fetchone()[0], "deleting")
        self.assertGreater(self.con.execute("select count(*) from part where session_id = ?", (sid,)).fetchone()[0], 0)
        with self.assertRaises(sqlite3.IntegrityError):
            self.con.execute(
                "insert into session (id, project_id, slug, directory, title, version, time_created, time_updated)"
                " values (?, 'p', 's', '/synthetic/x', 't', '0', 1, 1)", (sid,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.con.execute(
                "insert into part (id, message_id, session_id, time_created, time_updated, data) values"
                " ('part_x', 'msg_x', ?, 1, 1, '{}')", (sid,))
        self.con.rollback()

    def _png_chunks(self, payload):
        self.assertEqual(payload[:8], b"\x89PNG\r\n\x1a\n")
        chunks, i = [], 8
        while i < len(payload):
            (length,) = struct.unpack(">I", payload[i:i + 4])
            kind, body = payload[i + 4:i + 8], payload[i + 8:i + 8 + length]
            (crc,) = struct.unpack(">I", payload[i + 8 + length:i + 12 + length])
            chunks.append((kind, body, crc))
            i += 12 + length
        return chunks

    def test_tiny_png_is_a_structurally_valid_png(self):
        """夹具图片必须能被真实解码器接受：块结构、每块 CRC、IDAT 解压后的扫描行长度与像素都对得上。"""
        mod = self.mod
        for width, height, rgb in ((7, 5, (73, 143, 225)), (1, 1, (0, 0, 0)), (33, 17, (255, 9, 4))):
            with self.subTest(size=(width, height)):
                payload = mod.tiny_png(width, height, rgb)
                chunks = self._png_chunks(payload)
                self.assertEqual([kind for kind, _body, _crc in chunks], [b"IHDR", b"IDAT", b"IEND"])
                for kind, body, crc in chunks:
                    self.assertEqual(crc, zlib.crc32(kind + body) & 0xFFFFFFFF, kind)
                self.assertEqual(struct.unpack(">IIBBBBB", chunks[0][1]), (width, height, 8, 2, 0, 0, 0))
                self.assertEqual(chunks[2][1], b"")
                raw = zlib.decompress(chunks[1][1])
                self.assertEqual(len(raw), height * (1 + 3 * width))
                for row in range(height):
                    self.assertEqual(raw[row * (1 + 3 * width)], 0)                  # 每行滤波字节
                    self.assertEqual(raw[row * (1 + 3 * width) + 1:(row + 1) * (1 + 3 * width)], bytes(rgb) * width)
                # 夹具默认参数与全部场景图片都过同一套校验
        for path in self.fx.work.rglob("*"):
            if path.is_file() and path.suffix == ".png":
                self._png_chunks(path.read_bytes())

    def test_tiny_jpeg_is_a_structurally_valid_jpeg(self):
        payload = self.mod.tiny_jpeg()
        self.assertTrue(payload.startswith(b"\xff\xd8"))
        self.assertTrue(payload.endswith(b"\xff\xd9"))
        markers, i = [], 2
        while i < len(payload) - 1:
            self.assertEqual(payload[i], 0xFF, "marker prefix at %d" % i)
            marker = payload[i + 1]
            self.assertNotEqual(marker, 0x00)
            (length,) = struct.unpack(">H", payload[i + 2:i + 4])
            self.assertGreaterEqual(length, 2)
            markers.append("%02X" % marker)
            i += 2 + length
            if marker == 0xDA:      # SOS 之后是熵编码数据，直到 EOI
                tail = payload[i:]
                self.assertTrue(tail.endswith(b"\xff\xd9"))
                self.assertEqual(tail.count(b"\xff\xd9"), 1)
                break
        self.assertEqual(markers[:3], ["E0", "DB", "C0"])
        self.assertIn("C4", markers)
        self.assertEqual(markers[-1], "DA")
        # SOF0 里的高宽与上传附件声明的尺寸位一致（JPEG 上传的 metadata.image 不是随手写的 1x1）
        sof = payload.index(b"\xff\xc0")
        self.assertEqual(struct.unpack(">BHH", payload[sof + 4:sof + 9]), (8, 1, 1))
        upload = next(p for _, p in self._file_parts("alpha-child") if p["url"] == self.fx.uris["child-upload"])
        self.assertEqual((upload["metadata"]["image"]["width"], upload["metadata"]["image"]["height"]), (1, 1))
        self.assertEqual(self.mod._dimensions(payload), (1, 1))
        self.assertEqual(self.mod._dimensions(self.mod.tiny_png(9, 4)), (9, 4))
        self.assertIsNone(self.mod._dimensions(b"not an image"))

    def test_tiny_gif_is_a_structurally_valid_gif(self):
        """GIF 的宽高在逻辑屏幕描述里是「宽在前、高在后」的小端序，最容易读反：按结构逐段核对，并独立解码 LZW。"""
        payload = self.mod.tiny_gif(3, 7, color=(10, 200, 30))
        self.assertEqual(payload[:6], b"GIF89a")
        width, height, packed, background, aspect = struct.unpack("<HHBBB", payload[6:13])
        self.assertEqual((width, height), (3, 7))
        self.assertEqual((packed, background, aspect), (0x80, 0, 0))        # 全局色表，2 色
        self.assertEqual(payload[13:19], bytes((10, 200, 30, 255, 255, 255)))
        at = 19
        self.assertEqual(payload[at], 0x2C)                                  # 图像描述符
        self.assertEqual(struct.unpack("<HHHHB", payload[at + 1:at + 10]), (0, 0, 3, 7, 0))
        self.assertEqual(payload[at + 10], 2)                                # LZW 最小码长
        data = b""
        pos = at + 11
        while payload[pos]:                                                  # 数据子块：长度在前，0 结束
            data += payload[pos + 1:pos + 1 + payload[pos]]
            pos += 1 + payload[pos]
        self.assertEqual(payload[pos + 1:], b"\x3B")                         # 结束符之后没有别的字节
        self.assertEqual(_decode_gif_lzw(data, 2), [0] * (3 * 7))
        self.assertEqual(self.mod._dimensions(payload), (3, 7))              # 不得把宽高读反
        # 另一种长宽比再验一次，防止两个方向恰好相等
        self.assertEqual(self.mod._dimensions(self.mod.tiny_gif(5, 2)), (5, 2))
        # 场景里那张 GIF 的尺寸位取自同一个文件头
        part = next(p for _, p in self._file_parts("alpha-formats") if p["url"] == self.fx.uris["gif-paste"])
        self.assertEqual(part["mime"], "image/gif")
        self.assertEqual((part["metadata"]["image"]["width"], part["metadata"]["image"]["height"]), (3, 7))

    def test_sanitize_path_segment_matches_the_host_regex(self):
        """与宿主 `value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "unknown"` 逐码元等值：
        基本平面全部码位逐个比对，再比对增补平面与截断边界附近的组合串。"""
        keep = set(string.ascii_letters + string.digits + "._-")

        def host(value):
            units = []
            for ch in value:
                code = ord(ch)
                if code < 0x10000:
                    units.append(ch)
                else:
                    units.append(chr(0xD800 + ((code - 0x10000) >> 10)))
                    units.append(chr(0xDC00 + ((code - 0x10000) & 0x3FF)))
            return "".join(u if u in keep else "_" for u in units)[:120] or "unknown"

        sanitize = self.mod.sanitize_path_segment
        for code in list(range(0xD800)) + list(range(0xE000, 0x10000)):
            ch = chr(code)
            self.assertEqual(sanitize(ch), host(ch), "U+%04X" % code)
        astral = [chr(c) for c in (0x10000, 0x1D11E, 0x1F600, 0x10FFFF)]
        samples = astral + ["", "plain-Name_1.2", "/a/b\\c:d", "~!*'();@&=+$,#[]", "x" * 119 + "\U0001F600" + "y",
                            "x" * 120 + "\U0001F600", "\U0001F600" * 70, "sess_" + "a" * 200, "中文/路径", "\u0000\u001f"]
        for value in samples:
            with self.subTest(length=len(value)):
                self.assertEqual(sanitize(value), host(value))
        self.assertEqual(sanitize("\U0001F600"), "__")                      # 一个增补平面字符 = 两个码元
        self.assertEqual(len(sanitize("x" * 119 + "\U0001F600" + "y")), 120)  # 截断切在代理对中间，与 JS slice 一致

    def test_pure_helpers(self):
        mod = self.mod
        png = mod.tiny_png(7, 5)
        self.assertEqual(mod.sniff_magic(png), "image/png")
        self.assertEqual(png[16:24], (7).to_bytes(4, "big") + (5).to_bytes(4, "big"))
        self.assertEqual(mod.sniff_magic(mod.tiny_jpeg()), "image/jpeg")
        self.assertIsNone(mod.sniff_magic(b"<html>not an image</html>"))
        self.assertEqual(mod.sanitize_path_segment("../../etc/passwd"), ".._.._etc_passwd")
        self.assertEqual(mod.sanitize_path_segment("a/b\\c:d"), "a_b_c_d")
        self.assertEqual(mod.sanitize_path_segment(""), "unknown")
        self.assertEqual(mod.sanitize_path_segment("x" * 200), "x" * 120)


if __name__ == "__main__":
    unittest.main()
