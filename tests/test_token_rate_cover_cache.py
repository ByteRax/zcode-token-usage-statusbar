#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""token_rate 逐问路径的两处性能修复（2026-12-23，用户反馈「卡界面 / database is locked」排查批）：

1. 会话限定的 model_usage 查询走 (session_id, turn_id) 索引：宿主库上 query_source 只有寥寥几个
   取值，不干预时计划器选 query_source 单列索引、每次提问把全库的 main_turn 行扫一遍再按会话过滤，
   耗时随历史请求总量线性增长。scope_for / latest_turn_id 的回退探测给低选择性列前置一元 +。
2. 「首块即落章」规则的持久增量缓存：规则是整张 model_usage 的全表聚合，hook 与 --turn 每次都是
   新进程、进程内缓存帮不上，落到文件；命中只读水位与水位行主键两条 O(1) 语句，水位移动时先核对
   水位行没被换、再核对旧水位之下的行数，两条都成立才只聚合新增行。

夹具照宿主 model_usage 的列与索引铺；每个用例用临时目录（库、状态文件、缓存文件都在里面），
不触碰执行者的真实库、真实状态文件与真实缓存。实现取仓库根（拷进暂存目录后按路径加载），
不依赖插件副本同步。

运行：python3 -B -m unittest discover -s tests -p 'test_*.py'
"""
import contextlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
PLUGIN = REPO / "plugins" / "zcode-token-usage-statusbar"
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

import usage_stats as us  # noqa: E402
from tests.helpers.py_test_support import load_module  # noqa: E402

SID = "sess_cover_fixture"
EMPTY_RULES = {"by_model": [], "by_provider": [], "heterogeneous": []}
# 会改变库解析 / 会话选择 / 状态与缓存位置的环境变量：用例一律先剥掉再按需设置
ISOLATED_ENV = ("ZCODE_USAGE_DB", "ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB",
                "ZCODE_DATA_BASE_DIR", "ZCODE_SESSION_ID", "CLAUDE_SESSION_ID",
                "ZUSAGE_RATE_STATE_FILE", "ZUSAGE_PLUGIN_RUNTIME",
                "ZUSAGE_COVER_RULES_FILE", "ZUSAGE_COVER_RULES_CACHE")

# 列集与索引照宿主 4.2.x 的 model_usage（只留本链路读的列）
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
  reasoning_tokens integer not null default 0,
  cache_read_input_tokens integer not null default 0,
  cache_creation_input_tokens integer not null default 0,
  provider_id text
);
create index model_usage_query_source_idx on model_usage(query_source);
create index model_usage_session_turn_idx on model_usage(session_id, turn_id);
create index model_usage_started_model_idx on model_usage(started_at, provider_id, model_id);
"""
COLS = ",".join("?" * 16)   # usage_row 的列数（见 SCHEMA）


def _cleanup(tmp):
    # Windows：刚关闭的连接或杀软扫描可能仍短暂持有库文件句柄，重试几轮，仍失败则放弃清理
    for attempt in range(5):
        try:
            tmp.cleanup()
            return
        except OSError:
            time.sleep(0.2 * (attempt + 1))
    shutil.rmtree(tmp.name, ignore_errors=True)


def clean_env(**extra):
    env = {k: v for k, v in os.environ.items() if k not in ISOLATED_ENV}
    env.update(extra)
    return env


def rules_view(rules):
    """规则的可比对形态。"""
    return {"by_model": sorted(rules.by_model.items()),
            "by_provider": sorted(rules.by_provider),
            "heterogeneous": sorted(rules.heterogeneous)}


def usage_row(rid, model, provider, started, first_token, completed, ttft, out, reas,
              sid=SID, turn="turn_x", source="main_turn", status="completed"):
    return (rid, sid, turn, source, model, status, started, first_token, completed, ttft,
            100, out, reas, 0, 0, provider)


class Fixture(unittest.TestCase):
    """临时 HOME + 暂存脚本目录（token_rate.py 与其同目录依赖）+ 宿主同构的库。"""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(_cleanup, tmp)
        self.root = Path(tmp.name)
        self.home = self.root / "home"
        self.home.mkdir()
        self.scripts = self.root / "scripts"
        self.scripts.mkdir()
        for name in ("token_rate.py", "usage_stats.py", "runtime_lock.py"):
            shutil.copy(str(REPO / name), str(self.scripts / name))
        self.db = self.root / "db" / "db.sqlite"
        self.db.parent.mkdir()
        self.state = self.root / "state.json"
        self.cache = self.root / "zusage-cover-rules.json"   # 缺省位置：与状态文件同目录
        with contextlib.closing(self.connect()) as con:
            con.executescript(SCHEMA)
        self.t0 = int(time.time() * 1000) - 3_600_000
        self._seq = 0

    def connect(self):
        return sqlite3.connect(str(self.db))

    def load(self, name="tr_cover_cache", **env_extra):
        env = clean_env(HOME=str(self.home), USERPROFILE=str(self.home),
                        ZCODE_USAGE_DB=str(self.db), ZUSAGE_RATE_STATE_FILE=str(self.state))
        env.update(env_extra)   # 用例显式给的库路径等覆盖缺省
        with mock.patch.dict(os.environ, env, clear=True):
            return load_module(name, self.scripts / "token_rate.py")

    # ---- 夹具写入 ----
    def add(self, provider, model, n, covers, status="completed", ttft="auto", reasoning=None):
        """给 (provider, model) 追加 n 条行。covers=True 时首字时间与思考量无关（斜率 0），
        False 时首字时间 = 5ms × 思考量（斜率 5）。status 非 completed / ttft=None（首字缺失）/
        reasoning=0 的行不进聚合。"""
        rows = []
        for _ in range(n):
            self._seq += 1
            k = self._seq
            reas = reasoning if reasoning is not None else 100 * (k % 6 + 1)
            tt = (800 if covers else 5 * reas) if ttft == "auto" else ttft
            rows.append(usage_row("id%05d" % k, model, provider,
                                  self.t0 - 60000 + k * 1000,
                                  self.t0 - 50000 + k * 1000 if tt is not None else None,
                                  self.t0 - 40000 + k * 1000 if status == "completed" else None,
                                  tt, 600, reas, status=status))
        with contextlib.closing(self.connect()) as con:
            con.executemany("insert into model_usage values (%s)" % COLS, rows)
            con.commit()
        return rows

    def insert(self, rows):
        with contextlib.closing(self.connect()) as con:
            con.executemany("insert into model_usage values (%s)" % COLS, rows)
            con.commit()

    def seed(self):
        """非平凡规则集：模型级 True / False、异构供应商、样本不足、不进聚合的干扰行。"""
        self.add("p-cov", "m-cov", 6, True)
        self.add("p-std", "m-std", 6, False)
        self.add("p-mix", "m-a", 6, True)
        self.add("p-mix", "m-b", 6, False)
        self.add("p-small", "m-s", 3, True)
        self.add("p-noise", "m-n", 4, True, status="running")
        self.add("p-noise", "m-n", 4, False, reasoning=0)
        self.add("p-noise", "m-n", 4, True, ttft=None)   # 首字缺失：不进聚合
        expected = {"by_model": [(("p-cov", "m-cov"), True), (("p-mix", "m-a"), True),
                                 (("p-mix", "m-b"), False), (("p-std", "m-std"), False)],
                    "by_provider": ["p-cov"], "heterogeneous": ["p-mix"]}   # p-std 斜率 5ms/token，不落章
        self.assertEqual(self.direct(), expected, "夹具本身应给出上述规则（否则后续等价断言是空转）")

    def direct(self):
        """不经缓存的直接全量计算（另一个普通连接）。"""
        with contextlib.closing(self.connect()) as con:
            return rules_view(us.query_first_token_cover_rules(con))

    def traced(self, mod, fn):
        """用 open_db() 的连接跑 fn，返回 (结果, 该连接上执行过的语句)。"""
        stmts = []
        with contextlib.closing(mod.open_db()) as db:
            self.assertTrue(getattr(db, "zusage_rate_db", False), "open_db 的连接须带缓存标记")
            db.set_trace_callback(stmts.append)
            try:
                return fn(db), stmts
            finally:
                db.set_trace_callback(None)

    def aggregates(self, stmts):
        return [s for s in stmts if "group by provider_id, model_id" in s]

    def read_cache(self):
        return json.loads(self.cache.read_text(encoding="utf-8"))

    def assert_full_build(self, stmts):
        """本帧做的是全量重建：恰一条聚合语句，带上界、无下界（trace 回传的语句里绑定值已展开成字面量）。"""
        aggs = self.aggregates(stmts)
        self.assertEqual(len(aggs), 1, stmts)
        self.assertRegex(aggs[0], r"where rowid <= \d+ and status = 'completed'")
        self.assertNotIn("rowid > ", aggs[0])

    def assert_delta_build(self, stmts):
        """本帧做的是增量：恰一条聚合语句，同时带下界与上界。"""
        aggs = self.aggregates(stmts)
        self.assertEqual(len(aggs), 1, stmts)
        self.assertRegex(aggs[0], r"where rowid > \d+ and rowid <= \d+ and status = 'completed'")

    def write_cache(self, obj):
        self.cache.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")

    def plan(self, sql, args=()):
        with contextlib.closing(self.connect()) as con:
            return " | ".join(r[3] for r in con.execute("explain query plan " + sql, args))


class CoverStatsSqlTests(unittest.TestCase):
    """usage_stats：汇总 SQL 的三种形态与可加合并（单源，不带界时与改动前逐字相同）。"""

    def test_default_sql_is_the_original_full_aggregate(self):
        sql = us.cover_stats_sql()
        self.assertEqual(sql, us._COVER_STATS_SQL)
        self.assertNotIn("rowid", sql)
        self.assertIn("group by provider_id, model_id", sql)

    def test_bounded_forms(self):
        self.assertIn("where rowid > ? and rowid <= ? and status = 'completed'", us.cover_stats_sql(True, True))
        self.assertIn("where rowid <= ? and status = 'completed'", us.cover_stats_sql(False, True))
        self.assertIn("where rowid > ? and status = 'completed'", us.cover_stats_sql(True, False))
        for sql in (us.cover_stats_sql(True, True), us.cover_stats_sql(False, True), us.cover_stats_sql(True)):
            self.assertEqual(sql.count("where"), 1, sql)
            self.assertTrue(sql.endswith("group by provider_id, model_id"))

    def test_rows_to_stats_normalizes_nulls_and_merges_duplicates(self):
        rows = [("p", "m", 3, 10, None, 30, 40), ("p", None, 2, 5, 5, 5, 5), ("p", "m", 1, 1, 1, 1, 1)]
        self.assertEqual(us.cover_stats_from_rows(rows),
                         {("p", "m"): [4, 11, 1, 31, 41], ("p", None): [2, 5, 5, 5, 5]})

    def test_merge_is_additive_and_does_not_mutate_inputs(self):
        base = {("p", "m"): [1, 2, 3, 4, 5]}
        delta = {("p", "m"): [10, 20, 30, 40, 50], ("q", "n"): [7, 7, 7, 7, 7]}
        out = us.cover_stats_merge(base, delta)
        self.assertEqual(out, {("p", "m"): [11, 22, 33, 44, 55], ("q", "n"): [7, 7, 7, 7, 7]})
        self.assertEqual(base, {("p", "m"): [1, 2, 3, 4, 5]})
        self.assertEqual(delta, {("p", "m"): [10, 20, 30, 40, 50], ("q", "n"): [7, 7, 7, 7, 7]})

    def test_split_rows_merge_to_whole(self):
        import random
        rnd = random.Random(20261223)
        for _ in range(200):
            keys = {(rnd.choice(["p", "q"]), rnd.choice(["m", "n", None])) for _ in range(rnd.randint(1, 6))}
            rows = [k + tuple(rnd.randint(0, 50) for _ in range(5)) for k in keys]
            cut = len(rows) // 2
            whole = us.cover_stats_from_rows(rows)
            parts = us.cover_stats_merge(us.cover_stats_from_rows(rows[:cut]), us.cover_stats_from_rows(rows[cut:]))
            self.assertEqual(parts, whole)
            self.assertEqual(us.cover_rules_from_stats(parts), us.cover_rules_from_stats(whole))


class CoverCacheBuildTests(Fixture):
    """首查建缓存、命中只读水位、结果与直接全量计算逐项相同。"""

    def test_first_call_builds_cache_and_matches_direct(self):
        self.seed()
        mod = self.load()
        rules, stmts = self.traced(mod, lambda db: mod.first_token_cover_rules(db))
        self.assertEqual(rules_view(rules), self.direct())
        self.assertTrue(self.cache.is_file(), "首查应落缓存文件")
        aggs = self.aggregates(stmts)
        self.assertEqual(len(aggs), 1, stmts)
        self.assert_full_build(stmts)
        data = self.read_cache()
        self.assertEqual(data["v"], mod.COVER_CACHE_VERSION)
        self.assertEqual(data["db"][0], str(self.db))
        with contextlib.closing(self.connect()) as con:
            self.assertEqual(data["row_count"], con.execute("select count(*) from model_usage").fetchone()[0])
        self.assertEqual(sorted(s[0] for s in data["stats"]),
                         ["p-cov", "p-mix", "p-mix", "p-small", "p-std"])
        # 水位行的主键随缓存保存：下次调用凭它认出「最新的行被删后新行复用了 rowid」
        with contextlib.closing(self.connect()) as con:
            self.assertEqual(data["wm_id"], con.execute(
                "select id from model_usage where rowid = (select max(rowid) from model_usage)").fetchone()[0])

    def test_hit_reads_only_the_watermark_and_leaves_file_untouched(self):
        self.seed()
        mod = self.load()
        self.traced(mod, lambda db: mod.first_token_cover_rules(db))
        before = self.cache.read_bytes()
        (rules, stmts) = self.traced(mod, lambda db: mod.first_token_cover_rules(db))
        # 命中只读水位与水位行的主键（O(1) 定位），不查行数；trace 回传的语句里绑定值已展开成字面量
        self.assertEqual(len(stmts), 2, stmts)
        self.assertEqual(stmts[0], "select max(rowid) from model_usage")
        self.assertRegex(stmts[1], r"^select id from model_usage where rowid = \d+$")
        self.assertEqual(rules_view(rules), self.direct())
        self.assertEqual(self.cache.read_bytes(), before, "命中不写盘")

    def test_empty_table_is_cacheable(self):
        mod = self.load()
        rules, stmts = self.traced(mod, lambda db: mod.first_token_cover_rules(db))
        self.assertEqual(rules_view(rules), EMPTY_RULES)
        self.assertEqual(self.read_cache()["max_rowid"], 0)
        rules2, stmts = self.traced(mod, lambda db: mod.first_token_cover_rules(db))
        self.assertEqual(stmts, ["select max(rowid) from model_usage"])
        self.assertEqual(rules_view(rules2), EMPTY_RULES)

    def test_query_latest_and_turn_use_cached_rules_without_changing_results(self):
        # 规则真的参与评分：m-cov 行按首字窗（600 tok/s），空规则下会退回 started 窗；
        # m-std 行不落章、按 started 窗（50 tok/s）。缓存开关两侧完整返回逐字段相同。
        # 两行的完成时刻排在全部种子行之后，最近 5 条窗口的头一条确定是 L1（不给并列留余地）。
        self.seed()
        c1, c2 = self.t0 + 100000, self.t0 + 80000
        self.insert([
            usage_row("L2", "m-std", "p-std", c2 - 10000, c2 - 5000, c2, 5000, 500, 300, turn="turn_L"),
            usage_row("L1", "m-cov", "p-cov", c1 - 9000, c1 - 1000, c1, 8000, 600, 300, turn="turn_L"),
        ])
        on, off = self.load("tr_cover_on"), self.load("tr_cover_off")
        latest_on = on.query_latest(SID)
        # 开关是调用时读的：关闭侧的两次查询都在变量在位时跑
        with mock.patch.dict(os.environ, {"ZUSAGE_COVER_RULES_CACHE": "0"}):
            latest_off = off.query_latest(SID)
            turn_off = off.query_turn(SID, turn_id="turn_L")
        self.assertEqual(latest_on, latest_off)
        self.assertEqual(latest_on["latest"]["model"], "m-cov")
        self.assertEqual(latest_on["latest"]["tokPerSec"], 600)
        self.assertEqual([i["tokPerSec"] for i in latest_on["history"] if i["model"] == "m-std"], [50])
        self.assertTrue(self.cache.is_file())
        turn_on = on.query_turn(SID, turn_id="turn_L")
        self.assertEqual(turn_on, turn_off)
        self.assertEqual(turn_on["turn"]["requests"], 2)
        self.assertEqual(turn_on["turn"]["tokPerSec"], 100)   # (600 + 500) ÷ (1s + 10s)

    def test_hook_background_line_is_stable_across_cache_on_off(self):
        # hook 路径（prompt-submit → query_latest）：缓存开关两侧注入的背景行逐字节相同
        self.seed()
        plugin = self.root / "plugin"
        (plugin / "hooks").mkdir(parents=True)
        shutil.copy(str(PLUGIN / "hooks" / "prompt-submit.py"), str(plugin / "hooks" / "prompt-submit.py"))
        for name in ("token_rate.py", "usage_stats.py", "runtime_lock.py"):
            shutil.copy(str(REPO / name), str(plugin / name))

        def run(cache):
            env = clean_env(HOME=str(self.home), USERPROFILE=str(self.home), ZCODE_SESSION_ID=SID,
                            ZCODE_USAGE_DB=str(self.db), ZUSAGE_RATE_STATE_FILE=str(self.state),
                            ZUSAGE_PLUGIN_RUNTIME=str(self.root / "rt"), PYTHONDONTWRITEBYTECODE="1")
            if cache is not None:
                env["ZUSAGE_COVER_RULES_CACHE"] = cache
            proc = subprocess.run([sys.executable, str(plugin / "hooks" / "prompt-submit.py")], input="{}",
                                  capture_output=True, encoding="utf-8", env=env, timeout=60)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            return json.loads(proc.stdout)["hookSpecificOutput"]["additionalContext"]

        off = run("0")
        self.assertIn("token/s", off)
        self.assertFalse(self.cache.exists())
        self.assertEqual(run(None), off)
        self.assertTrue(self.cache.is_file(), "缓存文件应落在状态文件同目录")
        self.assertEqual(run(None), off)


class CoverCacheIncrementTests(Fixture):
    """纯追加走增量、非纯追加与过期走全量重建，任何路径的结果都等于直接全量计算。"""

    def setUp(self):
        super().setUp()
        self.seed()
        self.mod = self.load()
        self.traced(self.mod, lambda db: self.mod.first_token_cover_rules(db))   # 建缓存

    def rebuild_and_check(self):
        rules, stmts = self.traced(self.mod, lambda db: self.mod.first_token_cover_rules(db))
        self.assertEqual(rules_view(rules), self.direct())
        return stmts

    def test_append_aggregates_only_new_rows(self):
        self.add("p-cov", "m-cov", 5, True)
        self.add("p-new", "m-new", 6, False)   # 新 (供应商, 模型) 也进合并
        stmts = self.rebuild_and_check()
        aggs = self.aggregates(stmts)
        self.assertEqual(len(aggs), 1, stmts)
        self.assert_delta_build(stmts)

    def test_repeated_appends_stay_equal_to_direct(self):
        for round_no in range(4):
            self.add("p-cov", "m-cov", 3, round_no % 2 == 0)
            self.add("p-mix", "m-%d" % round_no, 5, round_no % 2 == 1)
            self.assert_delta_build(self.rebuild_and_check())   # round %d

    def test_deleting_rows_then_appending_forces_full_rebuild(self):
        # 删中间行：max_rowid 不变但行数变了——命中路径不查总数（设计取舍），下一次有新增时对不上账
        with contextlib.closing(self.connect()) as con:
            con.execute("delete from model_usage where id in ('id00003','id00004')")
            con.commit()
        self.add("p-cov", "m-cov", 2, False)
        self.assert_full_build(self.rebuild_and_check())

    def test_watermark_going_backwards_forces_full_rebuild(self):
        with contextlib.closing(self.connect()) as con:
            top = con.execute("select max(rowid) from model_usage").fetchone()[0]
            con.execute("delete from model_usage where rowid > ?", (top - 5,))
            con.commit()
        self.assert_full_build(self.rebuild_and_check())

    def test_rowid_reuse_with_fewer_rows_is_detected(self):
        # 删掉最高的几行后 SQLite 复用 rowid：新行数少于删掉的 → 水位回落 → 全量重建
        with contextlib.closing(self.connect()) as con:
            top = con.execute("select max(rowid) from model_usage").fetchone()[0]
            con.execute("delete from model_usage where rowid > ?", (top - 6,))
            con.commit()
        self.add("p-cov", "m-cov", 3, False)
        with contextlib.closing(self.connect()) as con:
            self.assertLess(con.execute("select max(rowid) from model_usage").fetchone()[0], top)
        self.assert_full_build(self.rebuild_and_check())

    def test_ttl_expiry_rebuilds_and_refreshes_timestamp(self):
        data = self.read_cache()
        data["built_at"] = time.time() - self.mod.COVER_CACHE_TTL_S - 10
        self.write_cache(data)
        self.assert_full_build(self.rebuild_and_check())
        self.assertGreater(self.read_cache()["built_at"], data["built_at"])

    def test_watermark_row_replaced_at_same_rowid_forces_full_rebuild(self):
        # 删掉最新的那一行，再插入一行：SQLite 让新行复用同一个 rowid，水位没变、行数没变——
        # 只有水位行的主键能认出来。若当成命中，替换行的统计要等 TTL 到期才进缓存
        with contextlib.closing(self.connect()) as con:
            top = con.execute("select max(rowid) from model_usage").fetchone()[0]
            old_id = con.execute("select id from model_usage where rowid = ?", (top,)).fetchone()[0]
            con.execute("delete from model_usage where rowid = ?", (top,))
            con.commit()
        self.add("p-small", "m-s", 1, True)   # 种子里 n=3 的那一对：再凑到 5 才出模型级判定
        with contextlib.closing(self.connect()) as con:
            self.assertEqual(con.execute("select max(rowid) from model_usage").fetchone()[0], top, "rowid 被复用")
            self.assertNotEqual(con.execute("select id from model_usage where rowid = ?", (top,)).fetchone()[0], old_id)
        rules, stmts = self.traced(self.mod, lambda db: self.mod.first_token_cover_rules(db))
        self.assert_full_build(stmts)
        self.assertEqual(rules_view(rules), self.direct())
        saved = dict((tuple(x[:2]), x[2:]) for x in self.read_cache()["stats"])
        self.assertEqual(saved[("p-small", "m-s")][0], 4, "替换进来的那一行被计入；当成命中则仍是 3")

    def test_top_rows_deleted_then_refilled_forces_full_rebuild(self):
        # 删掉最新的两行（比如删了最近一个会话）再补三行：新行复用 38、39 并多出 40，
        # 旧水位之下的行数与原来一样——水位行的主键对不上，才认得出下面的 rowid 被复用过
        with contextlib.closing(self.connect()) as con:
            top = con.execute("select max(rowid) from model_usage").fetchone()[0]
            con.execute("delete from model_usage where rowid > ?", (top - 2,))
            con.commit()
        self.add("p-small", "m-s", 3, True)
        with contextlib.closing(self.connect()) as con:
            below = con.execute("select count(*) from model_usage where rowid <= ?", (top,)).fetchone()[0]
            cached_count = self.read_cache()["row_count"]
            self.assertEqual(below, cached_count, "前提：旧水位之下的行数与缓存记录的一样")
        rules, stmts = self.traced(self.mod, lambda db: self.mod.first_token_cover_rules(db))
        self.assert_full_build(stmts)
        self.assertEqual(rules_view(rules), self.direct())
        self.assertEqual(rules.by_model.get(("p-small", "m-s")), True, "三行都计入才够 5 行出判定")

    def test_delete_k_then_insert_k_in_the_middle_forces_full_rebuild(self):
        # 中间删两行、末尾补两行：总数与新增行数的关系照样成立，只有「旧水位之下的行数」对不上
        with contextlib.closing(self.connect()) as con:
            con.execute("delete from model_usage where id in ('id00003', 'id00004')")   # p-cov 的两行
            con.commit()
        self.add("p-std", "m-std", 2, False)
        rules, stmts = self.traced(self.mod, lambda db: self.mod.first_token_cover_rules(db))
        self.assert_full_build(stmts)
        self.assertEqual(rules_view(rules), self.direct())
        self.assertNotIn(("p-cov", "m-cov"), rules.by_model, "p-cov 只剩 4 行不足 5；按增量合并会沿用 6 行的旧判定")
        self.assertNotIn("p-cov", rules.by_provider)

    def test_row_count_below_watermark_mismatch_forces_full_rebuild(self):
        # 缓存记的行数与旧水位之下的真实行数对不上（记少了）就不走增量——即使真实行数比记的还多；
        # 判定必须是相等，不能放宽成大于等于
        data = self.read_cache()
        data["row_count"] -= 1
        self.write_cache(data)
        self.add("p-small", "m-s", 1, True)   # 水位前进一帧，才会走到增量判定
        self.assert_full_build(self.rebuild_and_check())

    def test_stale_cache_base_still_yields_exact_rules(self):
        # 并发丢更新的模拟：别的进程把一份「落后好几轮」的缓存整份写回。
        # 充分统计量可加：落后基线 + 其后的全部新增行 = 直接全量计算，不重复累加。
        stale = self.cache.read_text(encoding="utf-8")
        for round_no in range(3):
            self.add("p-cov", "m-cov", 4, round_no % 2 == 0)
            self.rebuild_and_check()
        self.cache.write_text(stale, encoding="utf-8")
        self.add("p-std", "m-std", 3, True)
        self.assert_delta_build(self.rebuild_and_check())
        self.assertEqual(self.read_cache()["row_count"], len(self.all_rowids()))

    def all_rowids(self):
        with contextlib.closing(self.connect()) as con:
            return con.execute("select rowid from model_usage").fetchall()

    def test_row_inserted_after_watermark_read_is_counted_exactly_once(self):
        # 水位读数之后、聚合扫描之前别处提交了新行：本次聚合钉在水位之内不含它，下一次增量才收——
        # 既不漏也不重。在 max(rowid) 语句返回后立刻经另一个连接插 3 行来复现。
        self.rebuild_and_check()
        late = [usage_row("late%d" % i, "m-late", "p-late", self.t0 + i, self.t0 + i, self.t0 + 1000 + i,
                          700, 100, 100 * (i + 1)) for i in range(3)]

        def insert_late():
            self.insert(late)

        mod = self.mod
        real_open = mod.open_db

        class LateCursor:
            """水位语句的游标代理：调用方读出水位之后，再让别的连接提交迟到行。"""

            def __init__(self, cur):
                self._cur = cur

            def fetchone(self):
                row = self._cur.fetchone()
                insert_late()
                return row

        class LateInserter:
            zusage_rate_db = True

            def __init__(self, inner):
                self._inner = inner

            def execute(self, sql, *a):
                cur = self._inner.execute(sql, *a)
                return LateCursor(cur) if sql.startswith("select max(rowid)") else cur

            def __getattr__(self, name):
                return getattr(self._inner, name)

        with contextlib.closing(real_open()) as inner:
            mod.first_token_cover_rules(LateInserter(inner))
        cached = dict((tuple(s[:2]), s[2:]) for s in self.read_cache()["stats"])
        self.assertNotIn(("p-late", "m-late"), cached, "迟到行在水位之外，本次不得计入")
        self.assert_delta_build(self.rebuild_and_check())
        cached = dict((tuple(s[:2]), s[2:]) for s in self.read_cache()["stats"])
        self.assertEqual(cached[("p-late", "m-late")][0], 3, "迟到行恰好在下一次增量里计一次")


class CoverCacheGuardTests(Fixture):
    """缓存不适用的情形一律绕开（直接全量计算），且不留文件。"""

    def test_corrupt_or_foreign_cache_rebuilds(self):
        self.seed()
        mod = self.load()
        self.traced(mod, lambda db: mod.first_token_cover_rules(db))
        good = self.read_cache()
        variants = {
            "非 JSON": "{not json",
            "顶层是数组": json.dumps([1, 2]),
            "版本不符": json.dumps(dict(good, v=good["v"] + 1)),
            "库身份不符": json.dumps(dict(good, db=[good["db"][0], good["db"][1] + 1, good["db"][2]])),
            "统计量不是整数": json.dumps(dict(good, stats=[["p", "m", 1, "x", 0, 0, 0]])),
            "统计量是布尔": json.dumps(dict(good, stats=[["p", "m", True, 0, 0, 0, 0]])),
            "重复键": json.dumps(dict(good, stats=good["stats"][:1] * 2)),
            "缺字段": json.dumps({k: v for k, v in good.items() if k != "row_count"}),
            "built_at 不是数": json.dumps(dict(good, built_at="abc")),
            "wm_id 不是字符串": json.dumps(dict(good, wm_id=123)),
            "缺 wm_id": json.dumps({k: v for k, v in good.items() if k != "wm_id"}),
            "版本是旧版 1": json.dumps(dict(good, v=1)),
            "水位是负数": json.dumps(dict(good, max_rowid=-1)),
        }
        for label, text in variants.items():
            with self.subTest(label):
                self.cache.write_text(text, encoding="utf-8")
                rules, stmts = self.traced(mod, lambda db: mod.first_token_cover_rules(db))
                self.assertEqual(rules_view(rules), self.direct())
                self.assert_full_build(stmts)
                rebuilt = self.read_cache()
                rebuilt.pop("built_at")
                self.assertEqual(rebuilt, {k: v for k, v in good.items() if k != "built_at"})

    def test_load_accepts_good_shape_and_rejects_malformed_shape(self):
        # 读取端的校验直接钉住：字段形状不对一律当作没有缓存，不靠后续自愈兜
        self.seed()
        mod = self.load()
        self.traced(mod, lambda db: mod.first_token_cover_rules(db))
        good = self.read_cache()
        identity = mod._cover_cache_identity()
        self.cache.write_text(json.dumps(good, ensure_ascii=False), encoding="utf-8")
        loaded = mod._cover_cache_load(self.cache, identity)
        self.assertEqual(loaded["wm_id"], good["wm_id"])
        self.assertEqual(sorted(loaded["stats"]), sorted((tuple(x[:2])) for x in good["stats"]))
        for label, text in {
            "wm_id 不是字符串": json.dumps(dict(good, wm_id=123)),
            "缺 wm_id": json.dumps({k: v for k, v in good.items() if k != "wm_id"}),
            "版本是旧版 1": json.dumps(dict(good, v=1)),
            "统计量是布尔": json.dumps(dict(good, stats=[["p", "m", True, 0, 0, 0, 0]])),
        }.items():
            with self.subTest(label):
                self.cache.write_text(text, encoding="utf-8")
                self.assertIsNone(mod._cover_cache_load(self.cache, identity))

    def test_replaced_database_file_rebuilds(self):
        self.seed()
        mod = self.load()
        self.traced(mod, lambda db: mod.first_token_cover_rules(db))
        if os.stat(str(self.db)).st_ino == 0:
            self.skipTest("此平台 os.stat 不提供 st_ino")
        other = self.root / "other.sqlite"
        shutil.copy(str(self.db), str(other))
        os.replace(str(other), str(self.db))
        self.assertNotEqual(os.stat(str(self.db)).st_ino, self.read_cache()["db"][2])
        self.add("p-cov", "m-cov", 7, False)
        rules, stmts = self.traced(mod, lambda db: mod.first_token_cover_rules(db))
        self.assertEqual(rules_view(rules), self.direct())
        self.assert_full_build(stmts)

    def test_unmarked_connection_bypasses_cache(self):
        self.seed()
        mod = self.load()
        with contextlib.closing(self.connect()) as plain:
            self.assertEqual(rules_view(mod.first_token_cover_rules(plain)), self.direct())
            self.assertIsNone(getattr(plain, "zusage_rate_db", None))
        self.assertFalse(self.cache.exists(), "非 open_db 的连接不得读写缓存")

    def test_env_switch_disables_cache(self):
        self.seed()
        for value in ("0", "false", "off", "no"):
            with self.subTest(value):
                mod = self.load("tr_cover_off_" + value)
                # 开关是调用时读的：调用那一刻环境变量要在位
                with mock.patch.dict(os.environ, {"ZUSAGE_COVER_RULES_CACHE": value}):
                    rules, stmts = self.traced(mod, lambda db: mod.first_token_cover_rules(db))
                self.assertEqual(rules_view(rules), self.direct())
                self.assertNotIn("select max(rowid) from model_usage", stmts)
                self.assertFalse(self.cache.exists())
                self.assertEqual(list(self.root.glob("zusage-cover-rules*")), [])

    def test_memory_database_is_not_cached(self):
        mod = self.load(ZCODE_USAGE_DB=":memory:")
        self.assertIsNone(mod._cover_cache_identity())
        self.assertIsNone(mod.open_db())
        self.assertEqual(rules_view(mod.first_token_cover_rules(None)), EMPTY_RULES)
        self.assertFalse(self.cache.exists())

    def test_missing_database_is_not_cached(self):
        mod = self.load(ZCODE_USAGE_DB=str(self.root / "nowhere.sqlite"))
        self.assertIsNone(mod.open_db())
        self.assertEqual(rules_view(mod.first_token_cover_rules(None)), EMPTY_RULES)
        self.assertFalse(self.cache.exists())

    def test_cache_path_follows_state_file_and_env_override(self):
        mod = self.load()
        self.assertEqual(mod._cover_cache_path(), self.cache)
        moved = self.root / "elsewhere" / "state.json"
        mod.STATE_FILE = str(moved)
        self.assertEqual(mod._cover_cache_path(), moved.with_name(mod.COVER_CACHE_NAME))
        explicit = self.root / "x" / "cover.json"
        mod2 = self.load("tr_cover_path")
        # 位置是调用时求值的：环境变量要在调用那一刻在位
        with mock.patch.dict(os.environ, {"ZUSAGE_COVER_RULES_FILE": str(explicit)}):
            self.assertEqual(mod2._cover_cache_path(), explicit)

    def test_write_failure_falls_back_silently(self):
        self.seed()
        mod = self.load()
        # 缓存目标是个目录：读不了也写不进去；规则照常算出、不抛、不留临时文件
        locked = self.root / "locked"
        locked.mkdir()
        (locked / mod.COVER_CACHE_NAME).mkdir()
        mod.STATE_FILE = str(locked / "state.json")
        rules, _ = self.traced(mod, lambda db: mod.first_token_cover_rules(db))
        self.assertEqual(rules_view(rules), self.direct())
        self.assertEqual(sorted(p.name for p in locked.iterdir()), [mod.COVER_CACHE_NAME])

    def test_midway_error_falls_back_to_direct_full_computation(self):
        # 缓存流程中途抛错（这里让水位语句失败）：仍返回直接全量计算的结果
        self.seed()
        mod = self.load()
        real_open = mod.open_db

        class BrokenWatermark:
            zusage_rate_db = True

            def __init__(self, inner):
                self._inner = inner

            def execute(self, sql, *a):
                if sql.startswith("select max(rowid)"):
                    raise sqlite3.OperationalError("database is locked")
                return self._inner.execute(sql, *a)

            def __getattr__(self, name):
                return getattr(self._inner, name)

        def open_broken():
            return BrokenWatermark(real_open())

        mod.open_db = open_broken
        try:
            rules, stmts = self.traced(mod, lambda db: mod.first_token_cover_rules(db))
        finally:
            mod.open_db = real_open
        self.assertEqual(rules_view(rules), self.direct())
        self.assertEqual(len(self.aggregates(stmts)), 1)
        self.assertNotRegex(self.aggregates(stmts)[0], r"rowid (?:<=|>) \d+", "回退路径是原样的无界全量语句")
        self.assertEqual(self.aggregates(stmts)[0], us.cover_stats_sql())
        self.assertFalse(self.cache.exists())

    def test_old_usage_stats_without_stats_api_disables_cache(self):
        # 热文件分批部署：token_rate 先于 usage_stats 到位（有规则查询、没有充分统计量接口）时，
        # 规则照常出、不开缓存
        self.seed()
        fake = types.ModuleType("usage_stats")
        for name in dir(us):
            if name.startswith("_"):
                continue
            setattr(fake, name, getattr(us, name))
        for gone in ("cover_stats_sql", "cover_stats_from_rows", "cover_stats_merge", "cover_rules_from_stats"):
            self.assertTrue(hasattr(fake, gone))
            delattr(fake, gone)
        sentinel = us.FirstTokenCoverRules({"p-cov": True})
        fake.query_first_token_cover_rules = lambda con: sentinel
        saved = sys.modules.get("usage_stats")
        sys.modules["usage_stats"] = fake
        try:
            with mock.patch.dict(os.environ, clean_env(HOME=str(self.home), USERPROFILE=str(self.home),
                                                        ZCODE_USAGE_DB=str(self.db),
                                                        ZUSAGE_RATE_STATE_FILE=str(self.state)), clear=True):
                mod = load_module("tr_cover_mixed", self.scripts / "token_rate.py")
            self.assertFalse(mod._COVER_CACHE_API)
            with contextlib.closing(mod.open_db()) as db:
                self.assertIs(mod.first_token_cover_rules(db), sentinel)
            self.assertFalse(self.cache.exists())
        finally:
            if saved is None:
                sys.modules.pop("usage_stats", None)
            else:
                sys.modules["usage_stats"] = saved


class SessionScopePlanTests(Fixture):
    """会话限定的 model_usage 查询走 (session_id, turn_id) 索引，且结果与不带干预时逐行相同。"""

    def setUp(self):
        super().setUp()
        self.seed()
        # 另一个会话也有大量 main_turn 行：不带干预时计划器会去扫它们
        self.insert([usage_row("o%04d" % i, "m-std", "p-std", self.t0 - 90000 + i * 10, self.t0 - 89000 + i * 10,
                               self.t0 - 88000 + i * 10, 900 + i, 1, 0, sid="sess_other", turn="turn_o%d" % (i % 2))
                     for i in range(400)])
        self.mod = self.load()

    def test_scope_sql_uses_session_index_when_session_given(self):
        sql, args = self.mod.scope_for(None, SID)
        self.assertEqual(args, [SID])
        self.assertIn("where +status='completed' and +query_source='main_turn' and session_id = ?", sql)
        detail = self.plan(sql, args)
        self.assertIn("session_id=?", detail)
        self.assertNotIn("query_source=?", detail)

    def test_scope_probe_avoids_query_source_index(self):
        with contextlib.closing(self.connect()) as con:
            probes = []

            class Spy:
                def execute(self, sql, a=()):
                    probes.append(sql)
                    return con.execute(sql, a)

            sql, args = self.mod.scope_for(Spy(), SID, provider_col=True)
        self.assertEqual(len(probes), 1, probes)
        self.assertIn("+query_source='main_turn' and session_id = ? limit 1", probes[0])
        detail = self.plan(probes[0], [SID])
        self.assertIn("session_id=?", detail)
        self.assertNotIn("query_source=?", detail)
        self.assertEqual(args, [SID])

    def test_latest_turn_id_fallback_probe_avoids_query_source_index(self):
        with contextlib.closing(self.connect()) as con:
            probes = []

            class Spy:
                def execute(self, sql, a=()):
                    probes.append(sql)
                    return con.execute(sql, a)

            self.mod.latest_turn_id(Spy(), SID)
        probes = [s for s in probes if "+query_source='main_turn' limit 1" in s]
        self.assertEqual(len(probes), 1, probes)
        self.assertIn("+query_source='main_turn' limit 1", probes[0])
        detail = self.plan(probes[0], [SID])
        self.assertIn("session_id=?", detail)
        self.assertNotIn("query_source=?", detail)

    def test_session_fallback_without_main_turn_rows_keeps_the_hint(self):
        with contextlib.closing(self.connect()) as con:
            con.execute("delete from model_usage where session_id=? and query_source='main_turn'", (SID,))
            con.commit()
        with contextlib.closing(self.connect()) as con:
            sql, args = self.mod.scope_for(con, SID)
        self.assertEqual(args, [SID])
        self.assertTrue(sql.endswith("from model_usage where +status='completed' and session_id = ?"), sql)
        self.assertNotIn("query_source", sql)
        self.assertIn("session_id=?", self.plan(sql, args))
        # 对照：同样的库把 db=None 传进去就不探测，保持 main_turn 形态（既有契约）
        self.assertIn("+query_source='main_turn' and session_id = ?", self.mod.scope_for(None, SID)[0])

    def test_global_scope_without_session_is_unchanged(self):
        sql, args = self.mod.scope_for(None, "")
        self.assertEqual(args, [])
        self.assertIn("where status='completed' and query_source='main_turn'", sql)
        self.assertNotIn("+", sql)
        self.assertNotIn("session_id", sql)

    def test_rows_are_identical_with_and_without_the_plus_hint(self):
        sql, args = self.mod.scope_for(None, SID, provider_col=True)
        plain = sql.replace("+status", "status").replace("+query_source", "query_source")
        with contextlib.closing(self.connect()) as con:
            hinted = sorted(map(tuple, con.execute(sql, args)))
            self.assertGreater(len(hinted), 10)
            self.assertEqual(hinted, sorted(map(tuple, con.execute(plain, args))))

    def test_scope_probe_failure_widens_to_all_requests_like_before(self):
        # scope_for 的既有语义：探测抛错等同于「没有 main_turn 行」，回退为该会话全部已完成请求；
        # 回退形态同样带 +status 提示与会话条件（latest_turn_id 自己的探测才是 fail-closed）
        class ProbeFails:
            def __init__(self, inner):
                self._inner = inner

            def execute(self, sql, args=()):
                if "+query_source='main_turn' and session_id = ? limit 1" in sql:
                    raise sqlite3.OperationalError("probe failed")
                return self._inner.execute(sql, args)

        with contextlib.closing(self.connect()) as con:
            sql, args = self.mod.scope_for(ProbeFails(con), SID)
        self.assertTrue(sql.endswith("from model_usage where +status='completed' and session_id = ?"), sql)
        self.assertEqual(args, [SID])

    def test_open_db_connection_is_marked(self):
        with contextlib.closing(self.mod.open_db()) as db:
            self.assertTrue(getattr(db, "zusage_rate_db", False))
            self.assertEqual(db.execute("select 1").fetchone()[0], 1)


if __name__ == "__main__":
    unittest.main()
