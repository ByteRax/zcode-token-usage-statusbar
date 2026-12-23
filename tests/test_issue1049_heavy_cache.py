# -*- coding: utf-8 -*-
"""Issue #1049：完整会话行的重块（sub / agentUsage）按「会话族数据变没变」缓存，
并在 serve 常驻链上按修订号省略重传。

流式期泵每 1.5~3s 拉一帧，_session_snapshot 原先对最近池里每个完整行无条件重算
子代理聚合、子代理行扫描、agentUsage 装配（316 个子代理的历史会话单行 1.36s，
报告者 Windows 实测）。这些行里只有当前显示的会话在变，其余是闲置的兜底候选。

缓存（全部在临时文件库上跑，取得到库身份，缓存才会启用）：
  1. 命中：会话族四张表（model_usage / tool_usage / turn_usage / part）行号水位、
     本会话增量修订、价表代、首块规则都没变，且本帧轻量输入（last_turn / 会话用量 /
     会话均速耗时 / 模型费用 / 供应商集合 / 起止时刻）与建块时内容相等 → 复用同一对象，
     不发子代理聚合 SQL。
  2. 失效：族内任一表新增行、轻量输入内容变化（原地改写兜底）、超过 20s 兜底 → 重建。
  3. 等价：命中帧与冷算帧逐字节相同；「运行中」标记每帧现算，翻转不重算但换对象身份。
  4. 降级：内存库（取不到库身份）每次真算，与改前一致；缓存有界。

传输协议（serve 请求的 heavy 修订表）：协议关闭输出逐字节同旧；开启后完整行带
heavy_rev，修订号相等的行省略 sub / agentUsage（主进程回填）；一次性 json 不吃该键。

运行：python -B -m unittest tests/test_issue1049_heavy_cache.py
"""
import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import load_module
from tests.test_serve_stdio import NO_WINDOW, REPO, RUNTIME, isolated_env
from tests.test_unified_agent_usage import (
    MAIN, SUB_D, SUB_E, T1, T0, SESSION_DDL, _mu, _sess, fixture_b,
)

zusage = load_module("issue1049_heavy_zusage", "zusage.py")

CFG = {"context_window": 200000}
# 只在 build_heavy() 里发出的两条语句各自的独有片段：子代理聚合的联结条件、子代理行扫描的显式行序
# （子代理范围模型费用与任务名扫描只在有子会话行时才发，不作锚点）。命中帧一条都不发。
# set_trace_callback 回传的语句里绑定参数已展开成字面量，所以不能拿 "?" 做锚点。
HEAVY_SQL = ("s2.parent_id=", "order by m.query_source, m.rowid")
CACHE_NAMES = ("_HEAVY_CACHE", "_AGENT_LINK_CACHE", "_AGENT_LINK_STAMP", "_AGENT_LINK_AT",
               "_AGENT_LINK_POLL_AT", "_TASK_CACHE", "_TASK_AT", "_SESS_CACHE", "_SESS_WM",
               "_SESS_REV", "_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
               "_INCR_STATES", "_SPEED_CACHE", "_SPEED_WM", "_SPEED_META", "_DAYS_CACHE",
               "_DAYS_WM", "_COMPACT_CACHE")
T = 1_000_000_000


def _tool(con, tid, sid, call, turn, status="completed"):
    con.execute(
        "insert into tool_usage (id, session_id, tool_name, status, duration_ms, tool_call_id, turn_id)"
        " values (?,?,?,?,?,?,?)", (tid, sid, "Bash", status, 10, call, turn))


def _turn_row(con, tid, requests=4):
    con.execute(
        "insert into turn_usage (id, session_id, turn_id, status, model_request_count,"
        " input_tokens, output_tokens, computed_total_tokens) values (?,?,?,?,?,?,?,?)",
        (tid, MAIN, T1, "completed", requests, 20000, 4000, 24000))


def _text_part(con, pid, sid, seq=50):
    """父会话的普通文本 part（不是 Agent 工具 part）。"""
    con.execute(
        "insert into part (id, message_id, session_id, time_created, time_updated, data, sequence)"
        " values (?,?,?,?,?,?,?)",
        (pid, "m9", sid, T + seq, T + seq, json.dumps({"type": "text", "text": "x"}), seq))


def _dumps(obj):
    return json.dumps(obj, sort_keys=True)


class HeavyCacheBase(unittest.TestCase):
    def setUp(self):
        for name in CACHE_NAMES:
            cache = getattr(zusage, name, None)
            if isinstance(cache, dict):
                cache.clear()
                self.addCleanup(cache.clear)
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        self.addCleanup(zusage._COVERS_CACHE.update, ts=0.0, set=frozenset())
        self.tmp = tempfile.TemporaryDirectory(prefix="issue1049-heavy-")
        self.addCleanup(self.tmp.cleanup)          # 清理按后进先出：连接先关、目录后删
        db = str(Path(self.tmp.name) / "usage.sqlite")
        self.db_path = db
        self.con = sqlite3.connect(db)
        self.addCleanup(self.con.close)
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SESSION_DDL)
        fixture_b(self.con)
        self.con.commit()

    def snap(self, sid=MAIN, heavy=None):
        if heavy is None:       # 协议关闭：调用形状与旧实现一致
            return zusage._session_snapshot(self.con, sid, CFG)
        return zusage._session_snapshot(self.con, sid, CFG, heavy=heavy)

    def count_heavy(self, sid=MAIN):
        """跑一帧并返回 (行, 这一帧里发出的子代理聚合语句数)。"""
        seen = []

        def trace(stmt):
            if any(mark in stmt for mark in HEAVY_SQL):
                seen.append(stmt)

        self.con.set_trace_callback(trace)
        try:
            row = self.snap(sid)
        finally:
            self.con.set_trace_callback(None)
        return row, len(seen)


class HeavyCacheHitTests(HeavyCacheBase):
    def test_unchanged_session_reuses_bundle_without_heavy_sql(self):
        first, n1 = self.count_heavy()
        self.assertGreaterEqual(n1, 2, "首帧必须真算子代理聚合（否则后续断言空转）")
        second, n2 = self.count_heavy()
        self.assertEqual(n2, 0, "数据未变的第二帧不得再发子代理聚合语句")
        self.assertIs(second["sub"], first["sub"])
        self.assertIs(second["agentUsage"], first["agentUsage"])
        # 行本身与轻量字段照旧每帧现算（新对象，不是缓存行）
        self.assertIsNot(second, first)
        self.assertIsNot(second["tools"], first["tools"])
        self.assertIsNot(second["models"], first["models"])
        self.assertEqual(second["sid"], MAIN)

    def test_hit_frame_is_byte_identical_to_cold_frame(self):
        """命中帧 ≡ 冷算帧：规则 20 同款等价性（缓存只省计算，不改任何值）。"""
        self.snap()                                # 预热
        warm = self.snap()                         # 命中帧
        zusage._HEAVY_CACHE.clear()
        cold = self.snap()                         # 冷算帧
        self.assertIsNot(warm["sub"], cold["sub"])
        self.assertEqual(_dumps(warm), _dumps(cold))

    def test_running_flags_recomputed_each_frame_without_rebuild(self):
        """「运行中」是时间量：缓存命中也要每帧现算；翻转时换对象身份（rev 才会变）。

        子代理 29.5s 前完成（建块时仍在 30s 窗内），时钟只拨 2s：越过 20s 兜底线的话重建
        是另一条规则，量不到「命中路上现算」这一条。"""
        real_now = int(time.time() * 1000)
        _mu(self.con, "live-1", SUB_D, "turn_live", "subagent", "Fix-Sub", 1000, 100,
            st=real_now - 30500, ft=real_now - 30000, ct=real_now - 29500)
        self.con.commit()
        first = self.snap(heavy={})
        self.assertEqual([it["sid"] for it in first["sub"]["list"] if it["active"]], [SUB_D])
        self.assertTrue(first["sub"]["active"])
        rev1 = first["heavy_rev"]
        self.assertTrue(rev1, "入缓存的重块带修订号")
        later = (real_now + 2000) / 1000.0
        with mock.patch.object(time, "time", return_value=later):
            second, n = self.count_heavy()
        self.assertEqual(n, 0, "只是时间流逝不得重算子代理聚合")
        self.assertFalse(second["sub"]["active"])
        self.assertFalse(any(it["active"] for it in second["sub"]["list"]))
        self.assertIsNot(second["sub"], first["sub"], "标记翻转必须换对象（身份即 rev）")
        self.assertIs(second["agentUsage"], first["agentUsage"])
        # 逐项数值（除 active 外）与首帧一致
        def strip(row):
            return [{k: v for k, v in it.items() if k != "active"} for it in row["sub"]["list"]]
        self.assertEqual(strip(second), strip(first))
        # 翻转必须换修订号：否则 serve 仍按旧修订号省略、主进程回填旧块，翻转到不了渲染端
        with mock.patch.object(time, "time", return_value=later):
            flipped = self.snap(heavy={MAIN: rev1})
        self.assertIn("sub", flipped, "标记翻转即换号：带旧修订号的请求必须回全量")
        self.assertFalse(flipped["sub"]["active"])
        rev2 = flipped["heavy_rev"]
        self.assertNotEqual(rev2, rev1)
        with mock.patch.object(time, "time", return_value=later):
            stable = self.snap(heavy={MAIN: rev2})
        self.assertNotIn("sub", stable, "换号之后照常省略")
        self.assertEqual(stable["heavy_rev"], rev2)


class HeavyCacheInvalidationTests(HeavyCacheBase):
    def setUp(self):
        super().setUp()
        self.first, n = self.count_heavy()
        self.assertGreaterEqual(n, 2, "首帧必须真算子代理聚合（否则后续断言空转）")

    def assertRebuilt(self, row, n):
        self.assertGreaterEqual(n, 2, "族内数据变了必须重建")
        self.assertIsNot(row["sub"], self.first["sub"])

    def test_new_child_model_usage_row_rebuilds(self):
        _mu(self.con, "new-child", SUB_E, "turn_e9", "subagent", "Fix-Sub", 3000, 300)
        self.con.commit()
        row, n = self.count_heavy()
        self.assertRebuilt(row, n)
        self.assertEqual(row["sub"]["requests"], self.first["sub"]["requests"] + 1)

    def test_new_child_tool_usage_row_rebuilds(self):
        _tool(self.con, "tu-child-new", SUB_E, "call-x9", T0)
        self.con.commit()
        row, n = self.count_heavy()
        self.assertRebuilt(row, n)

    def test_new_tool_usage_error_on_child_rebuilds(self):
        _tool(self.con, "tu-child-err", SUB_D, "call-x1", T1, status="error")
        self.con.commit()
        row, n = self.count_heavy()
        self.assertRebuilt(row, n)

    def test_new_parent_part_row_rebuilds(self):
        _text_part(self.con, "p-text-1", MAIN)
        self.con.commit()
        row, n = self.count_heavy()
        self.assertRebuilt(row, n)

    def test_new_parent_main_row_rebuilds(self):
        _mu(self.con, "new-main", MAIN, T1, "main_turn", "Fix-Main", 1000, 100)
        self.con.commit()
        row, n = self.count_heavy()
        self.assertRebuilt(row, n)

    def test_turn_usage_row_landing_rebuilds_and_stays_consistent(self):
        _turn_row(self.con, "tu-row")
        self.con.commit()
        row, n = self.count_heavy()
        self.assertRebuilt(row, n)
        self.assertEqual(row["last_turn"]["tools_source"], "turn_usage")
        self.assertEqual(row["agentUsage"]["turn"]["main"]["requests"], 4,
                         "agentUsage.turn 必须与本帧 last_turn 同源同值")

    def test_in_place_rewrite_of_live_input_rebuilds(self):
        """行号水位看不见原地改写：靠轻量输入内容比对兜住，agentUsage 不与 last_turn 脱节。"""
        _turn_row(self.con, "tu-row")
        self.con.commit()
        self.count_heavy()
        self.con.execute("update turn_usage set model_request_count=9 where id='tu-row'")
        self.con.commit()
        row, n = self.count_heavy()
        self.assertRebuilt(row, n)
        self.assertEqual(row["last_turn"]["requests"], 9)
        self.assertEqual(row["agentUsage"]["turn"]["main"]["requests"], 9)

    def test_in_place_tool_status_rewrite_keeps_agent_usage_consistent(self):
        """tool_usage 行以 running 插入、原地改成 error：行号水位不动，靠轻量输入里的工具错误数兜住，
        agentUsage 内嵌的工具错误数必须与本帧现算的 tools.errors 一致。"""
        _tool(self.con, "tu-run", MAIN, "call-r9", T1, status="running")
        self.con.commit()
        row, n = self.count_heavy()          # 新行：重建
        self.assertRebuilt(row, n)
        self.assertEqual((row["tools"]["errors"], row["agentUsage"]["session"]["main"]["tool_errors"]), (0, 0))
        self.con.execute("update tool_usage set status='error' where id='tu-run'")
        self.con.commit()
        row, n = self.count_heavy()          # 水位不变：必须经轻量输入比对重建
        self.assertRebuilt(row, n)
        self.assertEqual((row["tools"]["errors"], row["agentUsage"]["session"]["main"]["tool_errors"]), (1, 1))

    def test_other_session_change_does_not_rebuild(self):
        """别的会话（非本会话族）来了新数据，本会话的重块照旧复用。"""
        _sess(self.con, "sess_other_root")
        _mu(self.con, "other-1", "sess_other_root", "turn_o", "main_turn", "Fix-Main", 10, 1)
        self.con.commit()
        row, n = self.count_heavy()
        self.assertEqual(n, 0)
        self.assertIs(row["sub"], self.first["sub"])

    def test_max_age_forces_rebuild_once(self):
        real_now = time.time()
        with mock.patch.object(time, "time", return_value=real_now + 21.0):
            row, n = self.count_heavy()
        self.assertRebuilt(row, n)
        with mock.patch.object(time, "time", return_value=real_now + 21.5):
            row2, n2 = self.count_heavy()
        self.assertEqual(n2, 0, "兜底重算只做一次，其后继续复用")
        self.assertIs(row2["sub"], row["sub"])


class HeavyCacheDegradationTests(HeavyCacheBase):
    def test_memory_db_never_caches(self):
        mem = sqlite3.connect(":memory:")
        self.addCleanup(mem.close)
        mem.row_factory = sqlite3.Row
        mem.executescript(SESSION_DDL)
        fixture_b(mem)
        seen = []
        mem.set_trace_callback(lambda stmt: seen.append(stmt) if any(mark in stmt for mark in HEAVY_SQL) else None)
        self.addCleanup(mem.set_trace_callback, None)
        first = zusage._session_snapshot(mem, MAIN, CFG)
        second = zusage._session_snapshot(mem, MAIN, CFG)
        self.assertGreaterEqual(len(seen), 4, "内存库每帧都真算（与改前一致）")
        self.assertIsNot(second["sub"], first["sub"])

    def test_cache_is_bounded(self):
        self.snap()
        for i in range(70):
            sid = "sess_bulk_%d" % i
            _sess(self.con, sid)
            _mu(self.con, "bulk-%d" % i, sid, "t", "main_turn", "Fix-Main", 10, 1)
        self.con.commit()
        for i in range(70):
            self.snap("sess_bulk_%d" % i)
        self.assertLessEqual(len(zusage._HEAVY_CACHE), 64)


class HeavyProtocolTests(HeavyCacheBase):
    """serve 请求的 heavy 修订表。"""

    def setUp(self):
        super().setUp()
        # 不读本机真实 config.json 里的宿主 / 远端配置
        patcher = mock.patch.object(zusage, "host_config", return_value={})
        patcher.start()
        self.addCleanup(patcher.stop)

    def frame(self, heavy="off"):
        kw = {} if heavy == "off" else {"heavy": heavy}
        return zusage.snapshot(MAIN, serve_con=self.con, **kw)

    @staticmethod
    def rows(frame):
        return [frame["session"]] + list(frame.get("recent") or [])

    @staticmethod
    def strip(frame):
        out = {k: v for k, v in frame.items() if k != "recent"}
        out["session"] = {k: v for k, v in frame["session"].items() if k != "heavy_rev"}
        out["recent"] = [{k: v for k, v in r.items() if k != "heavy_rev"} for r in frame["recent"]]
        return out

    def test_protocol_off_keeps_old_shape(self):
        frame = self.frame()
        self.assertFalse(any("heavy_rev" in r for r in self.rows(frame)), "协议关闭不带 heavy_rev")
        main = [r for r in self.rows(frame) if r["sid"] == MAIN]
        self.assertTrue(main)
        for r in main:
            self.assertIn("sub", r)
            self.assertIn("agentUsage", r)
        # 连跑两帧：命中缓存的帧与首帧逐字节相同（缓存只省计算）
        self.assertEqual(_dumps(frame), _dumps(self.frame()))

    def test_heavy_key_registers_rev_and_changes_nothing_else(self):
        plain = self.frame()
        registered = self.frame({})
        revs = {}
        for r in self.rows(registered):
            if "heavy_rev" not in r:
                continue
            self.assertIsInstance(r["heavy_rev"], str)
            self.assertTrue(r["heavy_rev"])
            self.assertIn("sub", r, "空表只登记修订号，不省略")
            self.assertIn("agentUsage", r)
            revs[r["sid"]] = r["heavy_rev"]
        self.assertIn(MAIN, revs)
        self.assertEqual(_dumps(self.strip(registered)), _dumps(plain), "登记修订号不改任何既有值")
        for r in self.rows(self.frame({})):
            if "heavy_rev" in r:
                self.assertEqual(r["heavy_rev"], revs[r["sid"]], "重块对象被复用：修订号不变")

    def test_matching_rev_omits_blocks_and_backfill_restores_frame(self):
        registered = self.frame({})
        revs = {r["sid"]: r["heavy_rev"] for r in self.rows(registered) if "heavy_rev" in r}
        omitted = self.frame(revs)
        source = {r["sid"]: r for r in self.rows(registered)}
        seen = set()
        for r in self.rows(omitted):
            # 进程内顶层 session 与 recent 里同一会话是同一个行对象（上线后是两份拷贝）：只处理一次
            if "heavy_rev" not in r or id(r) in seen:
                continue
            seen.add(id(r))
            self.assertEqual(r["heavy_rev"], revs[r["sid"]])
            self.assertNotIn("sub", r, "修订号相等：省略重块")
            self.assertNotIn("agentUsage", r)
            # 主进程回填：拷回登记帧的同会话重块后，整帧必须与登记帧逐字节相同
            r["sub"] = source[r["sid"]]["sub"]
            r["agentUsage"] = source[r["sid"]]["agentUsage"]
        self.assertEqual(_dumps(self.strip(omitted)), _dumps(self.strip(registered)))

    def test_stale_or_foreign_rev_gets_full_blocks(self):
        registered = self.frame({})
        rev = next(r["heavy_rev"] for r in self.rows(registered) if r["sid"] == MAIN)
        for bad in ({MAIN: "bogus.rev"}, {"sess_unknown": "x"}, {MAIN: 1, "": "y"}):
            frame = self.frame(bad)
            for r in self.rows(frame):
                if r.get("heavy_rev") == rev:
                    self.assertIn("sub", r, "修订号对不上必须回全量: %r" % (bad,))
                    self.assertIn("agentUsage", r)

    def test_changed_data_changes_rev(self):
        registered = self.frame({})
        old = next(r["heavy_rev"] for r in self.rows(registered) if r["sid"] == MAIN)
        _mu(self.con, "proto-child", SUB_E, "turn_e9", "subagent", "Fix-Sub", 3000, 300)
        self.con.commit()
        row = next(r for r in self.rows(self.frame({MAIN: old})) if r["sid"] == MAIN)
        self.assertIn("sub", row, "族内数据变了：旧修订号不再命中")
        self.assertNotEqual(row["heavy_rev"], old)

    def test_query_heavy_shapes(self):
        line = json.dumps
        self.assertEqual(zusage._query_heavy(line({"sids": [], "heavy": {"a": "r1"}})), {"a": "r1"})
        self.assertEqual(zusage._query_heavy(line({"sids": [], "heavy": {}})), {}, "空对象＝开启协议、不省略")
        self.assertIsNone(zusage._query_heavy(line({"sids": []})), "缺键＝协议关闭")
        for bad in ("x", [], 1, None, "r"):
            self.assertIsNone(zusage._query_heavy(line({"heavy": bad})), "非对象当无 heavy: %r" % (bad,))
        self.assertEqual(zusage._query_heavy(line({"heavy": {"ok": "r", "": "r", "n": 1, "v": ""}})),
                         {"ok": "r"}, "只收非空字符串键值")
        self.assertIsNone(zusage._query_heavy("sess_a,sess_b"))
        self.assertIsNone(zusage._query_heavy("not json"))
        self.assertIsNone(zusage._query_heavy(""))

    def _isolated(self):
        """隔离运行目录 + 净化 env 的子进程口径（同 test_serve_stdio）：价表不联网、库指向夹具。"""
        root = Path(self.tmp.name) / "runtime"
        root.mkdir()
        for name in RUNTIME:
            shutil.copy2(REPO / name, root / name)
        (root / "config.json").write_text('{"pricing": {"fetch": false}}', encoding="utf-8")
        home = Path(self.tmp.name) / "home"
        home.mkdir()
        env = isolated_env(home)
        return root, env

    def test_one_shot_json_ignores_heavy_key(self):
        root, env = self._isolated()
        home = Path(env["USERPROFILE"])
        db = home / ".zcode" / "cli" / "db" / "db.sqlite"
        db.parent.mkdir(parents=True)
        shutil.copy2(self.db_path, db)
        child = subprocess.run(
            [sys.executable, "-B", str(root / "zusage.py"), "json",
             json.dumps({"sids": [MAIN], "scopes": [], "heavy": {}})],
            capture_output=True, env=env, cwd=str(root), timeout=60, creationflags=NO_WINDOW)
        self.assertEqual(child.returncode, 0, child.stderr[-400:])
        frame = json.loads(child.stdout.decode("utf-8"))
        rows = [frame["session"]] + list(frame["recent"])
        self.assertFalse(any("heavy_rev" in r for r in rows), "一次性 json 不吃 heavy（硬边界）")
        self.assertTrue(all("sub" in r for r in rows if r["sid"] == MAIN))

    def test_serve_live_round_trip(self):
        """真子进程：无 heavy 同旧 → heavy:{} 登记 → 带修订号省略 → 数据变了回全量。"""
        root, env = self._isolated()
        home = Path(env["USERPROFILE"])
        db = home / ".zcode" / "cli" / "db" / "db.sqlite"
        db.parent.mkdir(parents=True)
        shutil.copy2(self.db_path, db)            # serve 按隔离 HOME 找库：把夹具库放到位
        err_path = Path(self.tmp.name) / "serve.err"
        err = open(err_path, "w+b")
        self.addCleanup(err.close)
        proc = subprocess.Popen(
            [sys.executable, "-B", str(root / "zusage.py"), "serve"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err,
            env=env, cwd=str(root), creationflags=NO_WINDOW)

        def kill():
            if proc.poll() is None:
                proc.kill()
            proc.communicate()

        self.addCleanup(kill)

        def ask(payload):
            proc.stdin.write((json.dumps(payload) + "\n").encode("utf-8"))
            proc.stdin.flush()
            line = proc.stdout.readline()
            self.assertTrue(line, "serve 在响应前退出")
            return json.loads(line.decode("utf-8"))

        def main_row(frame):
            return next(r for r in frame["recent"] if r["sid"] == MAIN)

        base = {"sids": [MAIN], "scopes": []}
        plain = ask(base)
        self.assertFalse(any("heavy_rev" in r for r in [plain["session"]] + plain["recent"]),
                         "不带 heavy 的请求输出同旧")
        registered = ask(dict(base, heavy={}))
        rev = main_row(registered)["heavy_rev"]
        self.assertIn("sub", main_row(registered))
        omitted = ask(dict(base, heavy={MAIN: rev}))
        self.assertNotIn("sub", main_row(omitted), "修订号相等：省略重块")
        self.assertNotIn("agentUsage", main_row(omitted))
        self.assertEqual(main_row(omitted)["heavy_rev"], rev)
        writer = sqlite3.connect(str(db), timeout=5)   # 写 serve 正在读的那份库
        try:
            _mu(writer, "live-child", SUB_E, "turn_e9", "subagent", "Fix-Sub", 3000, 300)
            writer.commit()
        finally:
            writer.close()
        changed = ask(dict(base, heavy={MAIN: rev}))
        self.assertIn("sub", main_row(changed), "数据变了：旧修订号不再命中")
        self.assertNotEqual(main_row(changed)["heavy_rev"], rev)


if __name__ == "__main__":
    unittest.main()
