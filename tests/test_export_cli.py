# -*- coding: utf-8 -*-
"""zusage.py export 子命令（WP10 本地导出 MVP）的行为与安全边界：
口径复用（total/gen_ms/cost 走既有事实源）、不覆盖已有文件、原子落盘、
行数上限、空库/缺列降级、隐私（无正文列）。全部用临时库与临时目录。"""
import csv
import io
import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))
from helpers.py_test_support import load_module  # noqa: E402

SCHEMA = """
create table model_usage (
  id text primary key,
  session_id text not null,
  turn_id text,
  query_source text not null,
  model_id text not null,
  status text not null,
  started_at integer not null,
  first_token_at integer,
  completed_at integer,
  time_to_first_token_ms integer,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  reasoning_tokens integer,
  computed_total_tokens integer not null default 0,
  provider_id text,
  cache_read_input_tokens integer,
  cache_creation_input_tokens integer,
  request_source text,
  error_type text,
  retry_count integer
);
create table session (id text primary key, title text, directory text);
"""


def make_db(path, rows):
    con = sqlite3.connect(path)
    try:
        con.executescript(SCHEMA)
        con.executemany(
            "insert into model_usage (id, session_id, turn_id, query_source, model_id, status, started_at,"
            " first_token_at, completed_at, time_to_first_token_ms, input_tokens, output_tokens,"
            " reasoning_tokens, computed_total_tokens, provider_id, cache_read_input_tokens,"
            " cache_creation_input_tokens, request_source) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            rows)
        con.commit()
    finally:
        con.close()   # 异常路径也关：Windows 上开着句柄会锁住整库，拖垮夹具清理


def run_export(tmp, db, args):
    """隔离环境直跑 export_cli：env 在「加载新模块实例」之前就位（zusage.DB_PATH 在
    import 时解析，事后改 env 无效——夹具必须用 load_module 全新加载）。绝不允许
    摸到真实库：env 钉死后 DB_PATH 只能落在夹具路径。"""
    old_cwd = os.getcwd()
    os.chdir(tmp)
    try:
        with _env(ZCODE_SESSION_DB_PATH=str(db)):
            mod = load_module("zusage_export_under_test", ROOT / "zusage.py")
            assert str(mod.DB_PATH) == str(db), "导出夹具必须钉住夹具库，不许回落真实库"
            return mod.export_cli(args)
    finally:
        os.chdir(old_cwd)


class _env:
    def __init__(self, **kw):
        self.kw = kw
        self.saved = {}

    def __enter__(self):
        for k, v in self.kw.items():
            self.saved[k] = os.environ.get(k)
            os.environ[k] = v

    def __exit__(self, *exc):
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def fixture_rows(now):
    day = 24 * 3600 * 1000
    return [
        ("r1", "sess-a", "t1", "main_turn", "m-a", "completed", now - day, now - day + 900,
         now - day + 3000, 900, 1000, 500, 100, 1500, "prov-a", 700, 0, "chat"),
        # 无窗行（completed 不晚于 started_at）：2026-12-18 起单缺首字回退 started 窗
        # 可评（曾有 gen_ms=500），要 gen_ms 为空须真的无窗；started_at 列 NOT NULL 且
        # 导出按 started_at 选行，不能置 NULL
        ("r2", "sess-a", "t1", "main_turn", "m-a", "error", now - 2 * day, None,
         now - 2 * day, None, 200, 0, 0, 200, "prov-a", None, None, "chat"),
        ("r3", "sess-b", "t9", "sub", "m-b", "completed", now - day - 5, now - day,
         now - day + 4000, 1000, 3000, 900, 10, 3900, "prov-b", 1000, 50, "chat"),
    ]


class ExportCliTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="zusage-export-")
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)
        self.now = int(time.time() * 1000)
        self.db = self.tmp / "db.sqlite"
        make_db(self.db, fixture_rows(self.now))

    def out_path(self, name="out.csv"):
        return self.tmp / name

    def test_csv_export_rows_and_columns(self):
        out = self.out_path()
        code = run_export(self.tmp, self.db, ["--days", "7", "--format", "csv", "--out", str(out)])
        self.assertEqual(code, 0)
        with open(out, encoding="utf-8-sig", newline="") as fh:
            rows = list(csv.DictReader(fh))
        self.assertEqual(len(rows), 3)
        names = set(rows[0].keys())
        for col in ("date", "session_id", "model", "status", "input_tokens", "output_tokens",
                    "total_tokens", "cache_hit_rate", "gen_ms", "est_cost_usd"):
            self.assertIn(col, names)
        by_id = {r["status"] + ":" + r["id"]: r for r in rows}
        self.assertEqual(by_id["completed:r1"]["total_tokens"], "1500")
        # 缓存命中率 = cache_read / input（口径与统计面一致）
        self.assertEqual(by_id["completed:r1"]["cache_hit_rate"], "0.7")
        # error 行也在（原样导出 status，消费端自滤）；gen_ms 对无生成窗口的行为空
        self.assertEqual(by_id["error:r2"]["gen_ms"], "")

    def test_csv_export_gen_ms_falls_back_to_started_window_without_first_token(self):
        """导出路径的回退正例：无首字但 started→completed 有效时 gen_ms 如实给出（窗口取 started_at，
        与 usage_stats.row_gen_ms 同口径），不是空也不是 0；有首字的行仍取 completed−first_token。"""
        db = self.tmp / "fallback.sqlite"
        base = self.now - 24 * 3600 * 1000
        make_db(db, [
            ("f1", "sess-c", "t1", "main_turn", "m-a", "completed", base, None, base + 2000,
             None, 1000, 300, 0, 1300, "prov-a", 0, 0, "chat"),
            ("f2", "sess-c", "t1", "main_turn", "m-a", "completed", base + 5000, base + 5400, base + 8000,
             400, 1000, 300, 0, 1300, "prov-a", 0, 0, "chat"),
        ])
        out = self.out_path("fallback.csv")
        code = run_export(self.tmp, db, ["--days", "7", "--format", "csv", "--out", str(out)])
        self.assertEqual(code, 0)
        with open(out, encoding="utf-8-sig", newline="") as fh:
            by_id = {r["id"]: r for r in csv.DictReader(fh)}
        self.assertEqual(by_id["f1"]["gen_ms"], "2000", "无首字：回退 started 窗 2000−0")
        self.assertEqual(by_id["f2"]["gen_ms"], "2600", "有首字：completed−first_token")

    def test_json_export_meta_contract(self):
        out = self.out_path("out.json")
        code = run_export(self.tmp, self.db, ["--days", "7", "--format", "json", "--out", str(out)])
        self.assertEqual(code, 0)
        data = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(data["meta"]["schema"], "zusage-export/1")
        self.assertEqual(data["meta"]["rowCount"], 3)
        self.assertIn("估算", data["meta"]["costNote"])
        self.assertNotIn("title", json.dumps(data["rows"][0]))

    def test_session_filter(self):
        out = self.out_path("filtered.json")
        code = run_export(self.tmp, self.db, ["--days", "7", "--session", "sess-b",
                                              "--format", "json", "--out", str(out)])
        self.assertEqual(code, 0)
        data = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(data["meta"]["rowCount"], 1)
        self.assertEqual(data["rows"][0]["session_id"], "sess-b")

    def test_refuses_existing_target(self):
        out = self.out_path()
        out.write_text("occupied", encoding="utf-8")
        code = run_export(self.tmp, self.db, ["--days", "7", "--out", str(out)])
        self.assertEqual(code, 2)
        self.assertEqual(out.read_text(encoding="utf-8"), "occupied")  # 原样保留

    def test_requires_explicit_out(self):
        code = run_export(self.tmp, self.db, ["--days", "7", "--format", "csv"])
        self.assertEqual(code, 2)

    def test_unknown_arg_fails(self):
        code = run_export(self.tmp, self.db, ["--days", "7", "--out", str(self.out_path("x.json")), "--evil"])
        self.assertEqual(code, 2)

    def test_no_temp_file_left_behind_on_failure(self):
        code = run_export(self.tmp, self.db, ["--days", "7", "--out", str(self.out_path())])
        self.assertEqual(code, 0)
        leftovers = [p.name for p in self.tmp.iterdir() if p.name.startswith(".zusage-export-")]
        self.assertEqual(leftovers, [])

    def test_max_rows_cap(self):
        code = run_export(self.tmp, self.db, ["--days", "7", "--max-rows", "2",
                                              "--out", str(self.out_path("cap.json"))])
        self.assertEqual(code, 2)

    def test_empty_range_exports_header_only(self):
        out = self.out_path("empty.csv")
        code = run_export(self.tmp, self.db, ["--days", "1", "--out", str(out)])  # 夹具最早也在昨天以前
        self.assertEqual(code, 0)
        text = out.read_text(encoding="utf-8-sig")
        self.assertEqual(text.count("\n"), 1)  # 仅表头

    def test_csv_formula_prefix_neutralized(self):
        # 恶意/异常 model_id 以 = 开头时，CSV 单元格被单引号中性化（04-D09）
        hostile_db = self.tmp / "hostile.sqlite"
        make_db(hostile_db, [("rx", "sess-x", "t", "main_turn", "=cmd|' /c calc'!", "completed",
                           int(time.time() * 1000) - 1000, None, int(time.time() * 1000), 1,
                           1, 0, 0, 2, "prov", None, None, "chat")])
        out = self.out_path("fx.csv")
        code = run_export(self.tmp, hostile_db, ["--days", "7", "--format", "csv", "--out", str(out)])
        self.assertEqual(code, 0)
        text = out.read_text(encoding="utf-8-sig")
        self.assertIn("'=cmd", text)

    def test_today_rows_are_included(self):
        # 边界钉住：end=明天 00:00（排他），今天全天的行必须在 --days 1 内（首版曾把今天整段排除）
        today_row = ("rt", "sess-today", "tt", "main_turn", "m-t", "completed",
                     self.now - 60 * 1000, self.now - 59 * 1000, self.now - 50 * 1000, 1000,
                     100, 20, 0, 120, "prov", None, None, "chat")
        today_db = self.tmp / "today.sqlite"
        make_db(today_db, [today_row])
        out = self.out_path("today.csv")
        code = run_export(self.tmp, today_db, ["--days", "1", "--out", str(out)])
        self.assertEqual(code, 0)
        text = out.read_text(encoding="utf-8-sig")
        self.assertIn("sess-today", text)

    def test_write_failure_maps_to_contract_exit(self):
        # R2-2 回归：写出阶段的 OSError（磁盘满/目标被占/权限拒绝）必须走 exit 2 + stderr
        # 脱敏文件名，而非 traceback；掩码函数对反斜杠/正斜杠路径都可用（曾经的未闭合字符类
        # 每调必抛 re.error）。用 mock replace 直命中 os.replace 的 OSError 分支（Windows 的
        # POSIX chmod 拦不住属主写，目录只读法在 win32 不可复现）。
        import unittest.mock as mock
        with _env(ZCODE_SESSION_DB_PATH=str(self.db)):
            mod = load_module("zusage_export_mask_test", ROOT / "zusage.py")
        self.assertEqual(mod._mask_export_path("C:" + chr(92) + "x" + chr(92) + "y" + chr(92) + "out.csv"), "out.csv")
        self.assertEqual(mod._mask_export_path("/var/tmp/out.json"), "out.json")
        out = self.out_path("denied.csv")
        with mock.patch.object(mod.os, "replace", side_effect=PermissionError(13, "denied")):
            code = run_export(self.tmp, self.db, ["--days", "7", "--format", "csv", "--out", str(out)])
        self.assertEqual(code, 2)
        leftovers = [q.name for q in self.tmp.iterdir() if q.name.startswith(".zusage-export-")]
        self.assertEqual(leftovers, [], "失败路径必须清掉临时文件")

    def test_no_privacy_columns_ever(self):
        out = self.out_path("p.json")
        run_export(self.tmp, self.db, ["--days", "7", "--format", "json", "--out", str(out)])
        text = out.read_text(encoding="utf-8")
        for banned in ("prompt", "content", "message", "title", "directory", "cwd", "text"):
            self.assertNotIn(banned, text)


if __name__ == "__main__":
    unittest.main()
