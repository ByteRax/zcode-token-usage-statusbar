# -*- coding: utf-8 -*-
"""pet-events 只读子命令（specs/smart-pet-quota-notify.md §5）的隔离回归。

全部用临时文件库（宿主 schema 夹具），绝不读真实用量库。覆盖：正常 turn/goal 行形状、
列不符与缺表 → unsupported schema、db_missing/db_locked、空结果、LIMIT 64 硬上限、
rowid/time_updated 水位过滤、NULL 列输出 null、只读（query_only + 文件字节不变）、
坏参数退出码 2 且无 stdout 契约、子进程 stdout 恒单行 JSON（UTF-8、不夹日志）。
"""
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import zusage  # noqa: E402

ZUSAGE = Path(__file__).resolve().parents[1] / "zusage.py"

# 子进程最小环境（与 tests/test_usage_detail.py 同款：Windows 需 SystemRoot/TEMP，
# HOME 与 USERPROFILE 一并指向夹具，防 zusage.py 导入期读真实 HOME）。
_KEEP_ENV = ("PATH", "SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP")
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

SCHEMA = """
CREATE TABLE turn_usage (
    session_id TEXT, turn_id TEXT, status TEXT, started_at INTEGER, first_token_at INTEGER,
    completed_at INTEGER, duration_ms INTEGER, tool_call_count INTEGER,
    input_tokens INTEGER, output_tokens INTEGER, cancelled_by_user INTEGER,
    context_exceeded INTEGER, error_type TEXT, user_message_id TEXT,
    PRIMARY KEY (session_id, turn_id)
);
CREATE TABLE session_target (
    session_id TEXT PRIMARY KEY, target_id TEXT, objective TEXT, status TEXT,
    time_created INTEGER, time_updated INTEGER
);
"""

SCHEMA_NO_FIRST_TOKEN = """
CREATE TABLE turn_usage (
    session_id TEXT, turn_id TEXT, user_message_id TEXT, status TEXT, started_at INTEGER,
    completed_at INTEGER, cancelled_by_user INTEGER, error_type TEXT
);
CREATE TABLE session_target (
    session_id TEXT, status TEXT, time_updated INTEGER
);
"""


def run_cli(args, home):
    env = {k: v for k, v in os.environ.items() if k in _KEEP_ENV}
    env["HOME"] = str(home)
    env["USERPROFILE"] = str(home)
    return subprocess.run(
        [sys.executable, "-B", str(ZUSAGE)] + args, env=env, timeout=60,
        capture_output=True, creationflags=_NO_WINDOW)


class PetEventsCliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="zusage-pet-events-")
        # 临时目录走 addCleanup（后进先出）：后登记的「关连接」先执行，再删目录。
        # Windows 上开着连接的库文件删不掉（WinError 32）；tearDown 会早于 addCleanup 执行，不能用。
        self.addCleanup(self.tmp.cleanup)
        home = Path(self.tmp.name)
        home.mkdir(parents=True, exist_ok=True)
        self.home = home
        self.db = home / "db.sqlite"

    def make_db(self, schema=SCHEMA):
        con = sqlite3.connect(self.db)
        con.executescript(schema)
        con.commit()
        return con

    def add_turn(self, con, rowid_hint, sid="s1", turn="t1", status="completed",
                 completed=1700000000000, first=1699999999000, cancelled=0, err=None, umid="msg_x"):
        con.execute(
            "INSERT INTO turn_usage (session_id, turn_id, status, started_at, first_token_at,"
            " completed_at, cancelled_by_user, error_type, user_message_id) VALUES (?,?,?,?,?,?,?,?,?)",
            (sid, turn, status, completed - 5000, first, completed, cancelled, err, umid))

    def test_normal_rows_shape_and_null_columns(self):
        con = self.make_db()
        self.add_turn(con, 1, sid="s1", turn="t1", status="completed")
        self.add_turn(con, 2, sid="s2", turn="t2", status="error", err="boom", umid=None)
        con.execute("INSERT INTO session_target (session_id, status, time_updated) VALUES ('s1','active',1700000001000)")
        con.commit()
        con.close()
        code, line, err = zusage.pet_events_cli([
            "--db", str(self.db), "--since-turn-rowid", "0", "--since-target-ts", "0"])
        self.assertEqual((code, err), (0, None))
        data = json.loads(line)
        self.assertEqual(len(data["turns"]), 2)
        self.assertEqual(data["turns"][0]["rowid"], 1)
        self.assertEqual(data["turns"][0]["session_id"], "s1")
        self.assertEqual(data["turns"][0]["turn_id"], "t1")
        self.assertEqual(data["turns"][0]["user_message_id"], "msg_x")
        self.assertEqual(data["turns"][0]["status"], "completed")
        self.assertEqual(data["turns"][0]["cancelled_by_user"], 0)
        self.assertIsNone(data["turns"][0]["error_type"])
        self.assertEqual(data["turns"][1]["error_type"], "boom")
        self.assertIsNone(data["turns"][1]["user_message_id"])
        self.assertEqual(data["goals"], [{"session_id": "s1", "status": "active", "time_updated": 1700000001000}])

    def test_empty_result(self):
        con = self.make_db()
        self.addCleanup(con.close)   # Windows：连接不关会让临时库删不掉（WinError 32，CI 实证）
        code, line, err = zusage.pet_events_cli(["--db", str(self.db), "--since-turn-rowid", "5", "--since-target-ts", "9"])
        self.assertEqual((code, err), (0, None))
        self.assertEqual(json.loads(line), {"turns": [], "goals": []})

    def test_watermark_filters(self):
        con = self.make_db()
        for i in range(3):
            self.add_turn(con, i + 1, turn="t%d" % i, completed=1000 + i)
        con.execute("INSERT INTO session_target (session_id, status, time_updated) VALUES ('s1','active',500)")
        con.execute("INSERT INTO session_target (session_id, status, time_updated) VALUES ('s2','active',900)")
        con.commit()
        con.close()
        code, line, _ = zusage.pet_events_cli(["--db", str(self.db), "--since-turn-rowid", "2", "--since-target-ts", "500"])
        data = json.loads(line)
        self.assertEqual([t["rowid"] for t in data["turns"]], [3])
        self.assertEqual([g["session_id"] for g in data["goals"]], ["s2"])

    def test_limit_64_hard_cap(self):
        con = self.make_db()
        for i in range(70):
            self.add_turn(con, i + 1, turn="t%02d" % i)
        con.commit()
        con.close()
        code, line, _ = zusage.pet_events_cli(["--db", str(self.db), "--since-turn-rowid", "0", "--since-target-ts", "0"])
        data = json.loads(line)
        self.assertEqual(len(data["turns"]), 64)
        self.assertEqual([t["rowid"] for t in data["turns"]], list(range(1, 65)))

    def test_missing_column_reports_schema(self):
        con = self.make_db(schema=SCHEMA_NO_FIRST_TOKEN)
        con.commit()
        con.close()
        code, line, _ = zusage.pet_events_cli(["--db", str(self.db), "--since-turn-rowid", "0", "--since-target-ts", "0"])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(line), {"unsupported": "schema:turn_usage:first_token_at"})

    def test_missing_table_reports_schema(self):
        con = sqlite3.connect(self.db)
        # 只建 turn_usage（全列在场），缺 session_target → 首个缺口落在 goal 表
        con.executescript(SCHEMA.split("CREATE TABLE session_target")[0])
        con.commit()
        con.close()
        code, line, _ = zusage.pet_events_cli(["--db", str(self.db), "--since-turn-rowid", "0", "--since-target-ts", "0"])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(line), {"unsupported": "schema:session_target:session_id"})

    def test_db_missing(self):
        code, line, _ = zusage.pet_events_cli(["--db", str(self.home / "nope.sqlite"), "--since-turn-rowid", "0", "--since-target-ts", "0"])
        self.assertEqual((code, json.loads(line)), (0, {"unsupported": "db_missing"}))

    def test_db_locked(self):
        con = self.make_db()
        con.execute("BEGIN EXCLUSIVE")
        try:
            code, line, _ = zusage.pet_events_cli(["--db", str(self.db), "--since-turn-rowid", "0", "--since-target-ts", "0"])
            self.assertEqual(code, 0)
            self.assertEqual(json.loads(line), {"unsupported": "db_locked"})
        finally:
            con.rollback()
            con.close()

    def test_readonly_connection_rejects_writes_and_file_unchanged(self):
        con = self.make_db()
        self.add_turn(con, 1)
        con.commit()
        con.close()
        before = self.db.read_bytes()
        ro, err = zusage._pet_events_open_ro(str(self.db))
        self.assertIsNone(err)
        try:
            self.assertEqual(ro.execute("PRAGMA query_only").fetchone()[0], 1)
            with self.assertRaises(sqlite3.OperationalError):
                ro.execute("INSERT INTO session_target (session_id, status, time_updated) VALUES ('x','active',1)")
        finally:
            ro.close()
        self.assertEqual(self.db.read_bytes(), before)
        zusage.pet_events_cli(["--db", str(self.db), "--since-turn-rowid", "0", "--since-target-ts", "0"])
        self.assertEqual(self.db.read_bytes(), before, "CLI 全程不得写库")

    def test_bad_args_exit_2_no_contract(self):
        self.assertEqual(zusage.pet_events_cli([])[0], 2)
        self.assertIsNone(zusage.pet_events_cli([])[1])
        self.assertEqual(zusage.pet_events_cli(["--db"])[0], 2)
        self.assertEqual(zusage.pet_events_cli(["--db", str(self.db), "--wat"])[0], 2)
        self.assertEqual(zusage.pet_events_cli(["--db", str(self.db), "--since-turn-rowid", "x"])[0], 2)
        self.assertEqual(zusage.pet_events_cli(["--db", str(self.db), "--since-target-ts", "-1"])[0], 2)
        self.assertEqual(zusage.pet_events_cli(["--db", str(self.db), "--since-turn-rowid", "-3", "--since-target-ts", "0"])[0], 2)

    def test_main_dispatch_via_subprocess_single_json_line(self):
        con = self.make_db()
        self.add_turn(con, 1, sid="s9", turn="t9")
        con.commit()
        con.close()
        r = run_cli(["pet-events", "--db", str(self.db), "--since-turn-rowid", "0", "--since-target-ts", "0"], self.home)
        self.assertEqual(r.returncode, 0, r.stderr.decode("utf-8", "replace"))
        out = r.stdout.decode("utf-8")
        self.assertEqual(out.count("\n"), 1, "stdout 恒单行（尾部换行）")
        data = json.loads(out)
        self.assertEqual(data["turns"][0]["session_id"], "s9")
        self.assertEqual(r.stderr, b"", "机器协议 stdout 不夹提示")

    def test_main_dispatch_bad_args_stderr(self):
        r = run_cli(["pet-events", "--wat"], self.home)
        self.assertEqual(r.returncode, 2)
        self.assertEqual(r.stdout, b"", "坏参数不产 stdout 契约")
        self.assertIn("pet-events", r.stderr.decode("utf-8"))

    def test_main_dispatch_db_path_with_uri_reserved_characters(self):
        """WDA-99（usage-detail `_ud_open` 的同根因）：库路径含 # / %41 / 中文时读到的仍是目标库。
        手拼 file: + as_posix() 时 # 截断 URI 并丢掉 mode=ro（回报一条假的 schema 错、打开或新建
        另一个库），%41 被当成转义（误报 db_locked）。逐入口矩阵另见 tests/test_ro_db_uri.py。"""
        base = Path(self.tmp.name)
        cases = (("proj #1 (test)", "db#main.sqlite"), ("pct %41", "db.sqlite"), ("用量 目录", "db.sqlite"))
        for i, (dirname, dbname) in enumerate(cases):
            with self.subTest(dirname=dirname, dbname=dbname):
                folder = base / ("case-%d" % i) / dirname
                folder.mkdir(parents=True)
                self.db = folder / dbname
                con = self.make_db()
                self.add_turn(con, 1, sid="s#", turn="t#")
                con.commit()
                con.close()
                before = sorted(p.relative_to(base) for p in base.rglob("*") if p.is_file())
                r = run_cli(["pet-events", "--db", str(self.db), "--since-turn-rowid", "0", "--since-target-ts", "0"], self.home)
                self.assertEqual(r.returncode, 0, r.stderr.decode("utf-8", "replace"))
                data = json.loads(r.stdout.decode("utf-8"))
                self.assertEqual([t["session_id"] for t in data.get("turns", [])], ["s#"], data)
                after = sorted(p.relative_to(base) for p in base.rglob("*") if p.is_file())
                self.assertEqual(after, before, "只读打开不能新建文件")


if __name__ == "__main__":
    unittest.main()
