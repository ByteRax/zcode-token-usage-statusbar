import os
import sqlite3
import tempfile
import unittest
from datetime import datetime, timedelta
from unittest import mock

import zusage


def setUpModule():
    if zusage._pricing is not None:
        zusage._pricing.start_refresh = lambda *a, **k: None


def _anchor(now_ms, seconds, span_ms=10_000):
    """now 之前 seconds 秒的夹具锚点，并保证 [t0, t0+span] 整段落在同一个本地日内：「今天」用量的断言不能
    因为跑在零点前后而变红。锚点前 60 秒贴着日界时，夹具行（最远 +9.2 秒）会跨到次日、today 桶只数到一部分，
    这时把锚点挪回前一天。夹具行永远落在过去，不会被 _speed_days 当成未来时间戳丢掉。"""
    t0 = now_ms - seconds * 1000
    day = zusage._day_start(datetime.fromtimestamp(t0 / 1000.0))
    day_end_ms = zusage._epoch_ms(day + timedelta(days=1))
    if t0 + span_ms >= day_end_ms:
        t0 = day_end_ms - max(span_ms, seconds * 1000) - 1000
    return t0


def _make_db(path):
    con = sqlite3.connect(path)
    con.row_factory = sqlite3.Row
    con.executescript(
        """
        CREATE TABLE session (
            id TEXT PRIMARY KEY,
            project_id TEXT,
            directory TEXT,
            parent_id TEXT,
            title TEXT
        );
        CREATE TABLE model_usage (
            id TEXT PRIMARY KEY,
            session_id TEXT,
            turn_id TEXT,
            model_id TEXT,
            provider_id TEXT,
            status TEXT,
            query_source TEXT,
            input_tokens INTEGER,
            output_tokens INTEGER,
            reasoning_tokens INTEGER,
            cache_read_input_tokens INTEGER,
            cache_creation_input_tokens INTEGER,
            computed_total_tokens INTEGER,
            tool_call_count INTEGER,
            retry_count INTEGER,
            duration_ms INTEGER,
            time_to_first_token_ms INTEGER,
            started_at INTEGER,
            first_token_at INTEGER,
            completed_at INTEGER
        );
        """
    )
    return con


def _insert_usage(con, uid, sid, tid, model="glm-4.5", prov="account:glm",
                  qs="main_turn", inp=1000, outp=200, cr=500, cw=50,
                  st=1000, ft=1200, ct=3200, tc=1, ret=0, status="completed"):
    con.execute(
        """INSERT INTO model_usage (
            id, session_id, turn_id, model_id, provider_id, status, query_source,
            input_tokens, output_tokens, reasoning_tokens, cache_read_input_tokens,
            cache_creation_input_tokens, computed_total_tokens, tool_call_count,
            retry_count, duration_ms, time_to_first_token_ms, started_at,
            first_token_at, completed_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (uid, sid, tid, model, prov, status, qs, inp, outp, 0, cr, cw,
         inp + outp, tc, ret, ct - st, ft - st, st, ft, ct),
    )
    con.commit()


def _unpack_sd(sd):
    mkeys = sd["mkeys"]
    out = []
    for b in sd["days"]:
        if b[2] == 0:
            continue
        msl = b[5]
        models = {}
        for i in range(0, len(msl), 5):
            models[mkeys[msl[i]]] = msl[i + 1:i + 5]
        out.append((b[:5], models, b[6] if len(b) > 6 else None))
    return sd["truncated"], out


class IncrementalAggTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db_path = os.path.join(self.tmp.name, "db.sqlite")
        self.con = _make_db(self.db_path)
        self.addCleanup(self.con.close)
        for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
                     "_SPEED_CACHE", "_SPEED_WM", "_SPEED_META", "_DAYS_CACHE", "_DAYS_WM",
                     "_INCR_STATES"):
            getattr(zusage, name).clear()
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())

    def _clear_outer_caches(self):
        for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
                     "_SPEED_CACHE", "_SPEED_WM", "_SPEED_META", "_DAYS_CACHE", "_DAYS_WM"):
            getattr(zusage, name).clear()

    def _snapshot_all(self, now_ms, anchor_ms=None):
        # 「今天」的窗口按夹具行所在的本地日算（日界与产品 _day_start 同款），不按测试机此刻的日期：
        # 零点后一分钟内跑时锚点已是昨天，按此刻取日界 today 桶恒空
        day = zusage._day_start(datetime.fromtimestamp((anchor_ms if anchor_ms is not None else now_ms) / 1000.0))
        s_ms, e_ms = zusage._epoch_ms(day), zusage._epoch_ms(day + timedelta(days=1))
        return {
            "scan": sorted(tuple(r) for r in zusage._scan_session_ids(self.con)),
            "fbk": zusage._provider_fallback_uncached(self.con),
            "today": tuple(zusage._today_usage(self.con, s_ms, e_ms)),
            "ap": zusage._all_projects_usage(self.con),
            "sh": zusage._speed_history(self.con),
            "sd": _unpack_sd(zusage._speed_days(self.con)),
        }

    def test_incremental_matches_full_across_inserts_and_multi_step_turn(self):
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 60)
        self.con.execute(
            "INSERT INTO session VALUES (?,?,?,?,?)",
            ("s1", "proj_a", "/tmp/proj_a", None, "first"),
        )
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 200, ct=t0 + 2200)
        self.con.commit()

        # 首帧建基线
        base_incr = self._snapshot_all(now_ms, t0)
        self.assertEqual(len(zusage._INCR_STATES), 1)
        st = next(iter(zusage._INCR_STATES.values()))
        self.assertEqual(st.last_rowid, 1)

        # 同轮 t1 追加第 2 次请求 + 新会话 s2（子代理）+ 新轮 t2
        self.con.execute(
            "INSERT INTO session VALUES (?,?,?,?,?)",
            ("s2", "proj_a", "/tmp/proj_a", "s1", "sub"),
        )
        _insert_usage(self.con, "u2", "s1", "t1", model="glm-4.6", prov="account:glm",
                      st=t0 + 3000, ft=t0 + 3300, ct=t0 + 5300, inp=1200, outp=300)
        _insert_usage(self.con, "u3", "s2", "t_sub", qs="subagent", prov="custom:x",
                      st=t0 + 4000, ft=t0 + 4200, ct=t0 + 6200, inp=500, outp=100)
        _insert_usage(self.con, "u4", "s1", "t2", model="glm-4.5", prov="account:zai",
                      st=t0 + 7000, ft=t0 + 7200, ct=t0 + 9200, inp=800, outp=150)

        self._clear_outer_caches()
        incr_res = self._snapshot_all(now_ms, t0)
        self.assertEqual(st.last_rowid, 4)

        # 禁用增量跑全量对照
        self._clear_outer_caches()
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            full_res = self._snapshot_all(now_ms, t0)

        self.assertEqual(incr_res, full_res)
        self.assertEqual(incr_res["fbk"], "account:zai")
        self.assertEqual(incr_res["today"][0], 4)
        self.assertEqual(incr_res["today"][11], 3)  # distinct turns: t1, t_sub, t2

    def test_incremental_matches_full_over_many_rounds_with_untouched_sessions(self):
        """多轮追加，每轮只有部分会话有新行（其余会话的累加器节点在增量 sync 里保持共享），含子代理行、
        新会话与新轮；每一轮都和关闭增量的全量路径逐项相等（会话级深拷只做脏会话之后的不变量守卫）。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 120, 90_000)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "proj_a", "/tmp/proj_a", None, "one"))
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s2", "proj_a", "/tmp/proj_a", None, "two"))
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)",
                         ("s3", "proj_a", "/tmp/proj_a", "s1", "sub"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 200, ct=t0 + 2200)
        _insert_usage(self.con, "u2", "s2", "t1", model="glm-4.6", st=t0 + 1000, ft=t0 + 1200, ct=t0 + 3200)
        _insert_usage(self.con, "u3", "s3", "t_sub", qs="subagent", prov="custom:x",
                      st=t0 + 2000, ft=t0 + 2200, ct=t0 + 4200)
        self._snapshot_all(now_ms, t0)
        st = next(iter(zusage._INCR_STATES.values()))
        plan = (("s1", "main_turn", "t1"), ("s3", "subagent", "t_sub"), ("s2", "main_turn", "t2"),
                ("s4", "main_turn", "t1"), ("s1", "main_turn", "t2"), ("s3", "subagent", "t_sub2"),
                ("s4", "main_turn", "t1"), ("s2", "main_turn", "t1"))
        for i, (sid, qs, tid) in enumerate(plan):
            if sid == "s4" and i == 3:
                self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)",
                                 ("s4", "proj_b", "/tmp/proj_b", None, "four"))
            _insert_usage(self.con, "m%d" % i, sid, tid, model="glm-4.5" if i % 2 else "glm-4.6",
                          prov="custom:x" if qs == "subagent" else "account:glm", qs=qs,
                          st=t0 + i * 9000, ft=t0 + i * 9000 + 300, ct=t0 + i * 9000 + 2300)
            self._clear_outer_caches()
            incr_res = self._snapshot_all(now_ms, t0)
            self.assertIs(next(iter(zusage._INCR_STATES.values())), st)
            self._clear_outer_caches()
            with mock.patch.object(zusage, "_incr_get", return_value=None):
                full_res = self._snapshot_all(now_ms, t0)
            self.assertEqual(incr_res, full_res, "round %d (%s)" % (i, sid))
        self.assertEqual(st.ap_sess_agg["s4"][1], 2)
        self.assertEqual(len(st.ap_sess_agg["s1"][0]), 2)

    def test_delete_triggers_full_rebuild(self):
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        _insert_usage(self.con, "u2", "s1", "t2", st=t0 + 2000, ft=t0 + 2100, ct=t0 + 3100)

        self._snapshot_all(now_ms, t0)
        st_old = next(iter(zusage._INCR_STATES.values()))

        # 删除第一行，max(rowid) 不变但 count(*) 减少
        self.con.execute("DELETE FROM model_usage WHERE id='u1'")
        self.con.commit()
        self._clear_outer_caches()

        res = self._snapshot_all(now_ms, t0)
        st_new = next(iter(zusage._INCR_STATES.values()))
        self.assertIsNot(st_new, st_old)
        self.assertEqual(res["today"][0], 1)

    def test_session_metadata_change_reflected_without_rebuild(self):
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 20)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/alpha", None, "old-title"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        self._snapshot_all(now_ms, t0)

        self.con.execute("UPDATE session SET title='new-title', directory='/tmp/beta' WHERE id='s1'")
        self.con.commit()
        self._clear_outer_caches()

        res = self._snapshot_all(now_ms, t0)
        self.assertEqual(res["ap"]["projects"][0]["name"], "beta")
        self.assertEqual(res["sh"]["snames"][0], "new-title")

    def test_cross_day_and_rebuild_ttl(self):
        d1 = datetime(2026, 11, 20, 12, 0, 0)
        t0 = int(d1.timestamp() * 1000)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)

        with mock.patch.object(zusage, "_day_start", return_value=datetime(2026, 11, 20, 0, 0, 0)):
            r1 = zusage._today_usage(self.con, t0 - 3600_000, t0 + 3600_000)
            self.assertEqual(r1[0], 1)
            st1 = next(iter(zusage._INCR_STATES.values()))

        # 跨自然日：自动重建基线
        d2 = datetime(2026, 11, 21, 0, 0, 0)
        with mock.patch.object(zusage, "_day_start", return_value=d2):
            self._clear_outer_caches()
            r2 = zusage._today_usage(self.con, int(d2.timestamp() * 1000), int((d2 + timedelta(days=1)).timestamp() * 1000))
            self.assertEqual(r2[0], 0)
            st2 = next(iter(zusage._INCR_STATES.values()))
            self.assertIsNot(st2, st1)

    def test_memory_db_and_missing_cols_fallback(self):
        mem = _make_db(":memory:")
        self.addCleanup(mem.close)
        self.assertIsNone(zusage._incr_get(mem))

        slim_path = os.path.join(self.tmp.name, "slim.sqlite")
        slim = sqlite3.connect(slim_path)
        self.addCleanup(slim.close)
        slim.execute("CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT)")
        slim.commit()
        self.assertIsNone(zusage._incr_get(slim))

    # ---- v502：speed_days 本地日边界表二分 ≡ 原逐行 fromtimestamp 归属（WP3 子项 10）----
    def test_speed_days_bucketing_matches_fromtimestamp_reference(self):
        """窗口内每个本地零点边界的 -1ms / 恰零点 / +1ms / 当日正午 / 次边界前 1ms 全覆盖，
        加 NULL turn_id 逐行计次与未来行：增量首建与全量回退两条路径的日桶 (n, turns, tin,
        tout) 与 truncated 必须和原 fromtimestamp 参考实现逐桶全等（任何固定 86400000 整除
        或 off-by-one 变异都会在本机日历上变红）。"""
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        start0 = zusage._day_start() - timedelta(days=zusage._SPEED_DAYS_MAX_DAYS - 1)
        start_ms = zusage._epoch_ms(start0)
        start_date = start0.date()
        today_date = zusage._day_start().date()
        bounds = zusage._speed_day_bounds(start_date, zusage._SPEED_DAYS_MAX_DAYS)
        self.assertEqual(bounds[0], start_ms)

        def ref_idx(ct):
            if ct < start_ms:
                return "trunc"
            day = datetime.fromtimestamp(ct / 1000).date()
            if day > today_date or day < start_date:
                return "future"
            return (day - start_date).days

        def uid_of(j):
            return "u%04d" % j

        cts = []
        for i, b in enumerate(bounds):
            cts += [b - 1, b, b + 1, b + 43_200_000]
            if i + 1 < len(bounds):
                cts.append(bounds[i + 1] - 1)
        base = datetime(2026, 1, 15, 12, 30, 0)
        for k in range(7):   # 少量非边界散点 + NULL turn_id 行
            cts.append(int((base + timedelta(days=37 * k, hours=3 + k)).timestamp() * 1000))

        def tid_of(j):
            if j % 11 == 0:
                return None                      # NULL 行：逐行独立计次
            if j % 13 in (0, 1):
                return "tdup%04d" % (j // 13)    # 相邻两行同轮：去重为一轮
            return "t%04d" % j

        n_by, tk_by = {}, {}
        turn_keys = {}
        for j, ct in enumerate(cts):
            idx = ref_idx(ct)
            tid = tid_of(j)
            if idx not in ("trunc", "future"):   # trunc 只置 truncated，future 丢弃：都不进桶
                n_by[idx] = n_by.get(idx, 0) + 1
                prev_tk = tk_by.get(idx, (0, 0))
                tk_by[idx] = (prev_tk[0] + 10, prev_tk[1] + 10 + j)   # (tin, tout)
                # 与实现同键规则：非空 (sid, turn_id)，NULL 行每行独立（uid 唯一替代 rowid）
                turn_keys.setdefault(idx, set()).add(("s1", uid_of(j)) if tid is None else ("s1", tid))
            _insert_usage(self.con, uid_of(j), "s1", tid,
                          inp=10, outp=10 + j, st=ct - 800, ft=ct - 500, ct=ct)
        turns_by = {idx: len(keys) for idx, keys in turn_keys.items()}
        self.con.commit()

        truncated_ref = 1 if min(cts) < start_ms else 0

        def collect(sd):
            days = sd["days"]
            got_n = {i: b[2] for i, b in enumerate(days) if b[2]}
            got_turns = {i: b[3] for i, b in enumerate(days) if b[2]}
            got_tk = {i: (b[6][0], b[6][1]) for i, b in enumerate(days) if b[2]}
            return got_n, got_turns, got_tk, sd["truncated"]

        zusage._INCR_STATES.clear()
        sd_incr = collect(zusage._speed_days_safe(self.con))
        self.assertEqual(sd_incr[0], n_by)
        self.assertEqual(sd_incr[1], turns_by, "distinct 轮数：NULL 行逐行计次")
        self.assertEqual(sd_incr[2], tk_by)
        self.assertEqual(sd_incr[3], truncated_ref)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            sd_fb = collect(zusage._speed_days(self.con))
        self.assertEqual(sd_fb, sd_incr, "全量回退与增量路径逐桶全等")

    def test_speed_days_delta_append_marks_truncated(self):
        """增量态追加早于窗口起点的行：truncated 只能由 _apply_speed_days 置位（建态 min()
        探针覆盖不到 delta 行）。变异：丢掉 idx<0 分支的 sd_truncated = 1，本用例变红。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        sd1 = zusage._speed_days_safe(self.con)
        self.assertEqual(sd1["truncated"], 0, "前提：建态无窗口外行，truncated 应为 0")
        start_ms = sd1["start"]
        ancient_ct = start_ms - 86_400_000
        _insert_usage(self.con, "u2", "s1", "t2", st=ancient_ct - 800,
                      ft=ancient_ct - 500, ct=ancient_ct)
        key = zusage._db_cache_key(self.con)
        hit = zusage._DAYS_CACHE[key]
        zusage._DAYS_CACHE[key] = (hit[0] - zusage._AGG_TTL_MS - 1, hit[1])
        sd2 = zusage._speed_days_safe(self.con)
        self.assertEqual(sd2["truncated"], 1, "delta 路径的窗口外旧行必须置 truncated")
        nz1 = [b[2] for b in sd1["days"] if b[2]]
        nz2 = [b[2] for b in sd2["days"] if b[2]]
        self.assertEqual(nz1, nz2, "窗口外旧行不进任何日桶")

    def test_sync_rebuilds_when_tail_row_id_changes_in_place(self):
        """锚点检测：count 与 max(rowid) 都不变、只有 last_rowid 处的 id 被原地改写时必须重建
        （变异：去掉锚点比对，本用例变红——增量状态被当未变复用）。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        _insert_usage(self.con, "u2", "s1", "t2", st=t0 + 2000, ft=t0 + 2100, ct=t0 + 3100)
        self._snapshot_all(now_ms, t0)
        st_old = next(iter(zusage._INCR_STATES.values()))
        self.con.execute("update model_usage set id='u2-replaced' where rowid=2")
        self.con.commit()
        self._clear_outer_caches()
        self._snapshot_all(now_ms, t0)
        st_new = next(iter(zusage._INCR_STATES.values()))
        self.assertIsNot(st_new, st_old, "锚点 id 变化：必须全量重建")

    def test_sync_rebuilds_when_tail_row_is_deleted(self):
        """删除尾行使 max(rowid) < last_rowid（库被替换/截断的形态）：不得按增量路径继续。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        _insert_usage(self.con, "u2", "s1", "t2", st=t0 + 2000, ft=t0 + 2100, ct=t0 + 3100)
        self._snapshot_all(now_ms, t0)
        st_old = next(iter(zusage._INCR_STATES.values()))
        self.con.execute("delete from model_usage where rowid=2")
        self.con.commit()
        self._clear_outer_caches()
        res = self._snapshot_all(now_ms, t0)
        st_new = next(iter(zusage._INCR_STATES.values()))
        self.assertIsNot(st_new, st_old)
        self.assertEqual(res["today"][0], 1, "被删尾行不得残留进今日计数")

    def test_sync_unchanged_skips_probe_when_database_untouched(self):
        """库自上次探针以来逐字节未变（同连接的 data_version 与 total_changes 都没动）时，未变 sync 只读
        变化戳、不再做 max(rowid)/count(*) 探针（count(*) 是随总行数线性增长的覆盖索引扫描）；库一旦
        变过，合并探针必须照发而且仍是一条（变异：去掉短路，未变 sync 重新出现探针；短路后库变过
        却不发探针，last_rowid 断言变红）。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        self._snapshot_all(now_ms, t0)
        st = zusage._incr_get(self.con)            # 新建态后的第一次 sync：完整探针并记下变化戳
        stmts = []
        self.con.set_trace_callback(stmts.append)
        try:
            self.assertIs(zusage._incr_get(self.con), st)   # 库没变
            norm = [" ".join(s.split()) for s in stmts]
            self.assertFalse(any("count(*)" in s or "max(rowid)" in s for s in norm),
                             "库未变：不得再做 count(*)/max(rowid) 探针")
            self.assertTrue(any("data_version" in s for s in norm))
            del stmts[:]
            _insert_usage(self.con, "u2", "s1", "t2", st=t0 + 2000, ft=t0 + 2100, ct=t0 + 3100)
            self.assertIs(zusage._incr_get(self.con), st)   # 本连接写过（total_changes 前进）
            norm = [" ".join(s.split()) for s in stmts]
            probes = [s for s in norm if "max(rowid)" in s and "count(*)" in s]
            self.assertEqual(len(probes), 1, "库变过：合并探针必须照发，且仍合并为一条")
            self.assertEqual(st.last_rowid, 2)
            self.assertEqual(st.ap_sess_agg["s1"][1], 2)
        finally:
            self.con.set_trace_callback(None)

    def test_sync_probe_skip_needs_no_external_commit_and_same_connection(self):
        """短路的两个前提逐个证伪：别的连接提交过（本连接 total_changes 不动，只有 data_version 能
        发现）、换了连接对象（不同连接的 data_version 不可比），都必须重新探针。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 60)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        self._snapshot_all(now_ms, t0)
        st = zusage._incr_get(self.con)
        other = sqlite3.connect(self.db_path)
        other.row_factory = sqlite3.Row
        self.addCleanup(other.close)
        _insert_usage(other, "u2", "s1", "t2", st=t0 + 2000, ft=t0 + 2100, ct=t0 + 3100)   # 别的连接提交
        stmts = []
        self.con.set_trace_callback(stmts.append)
        try:
            self.assertIs(zusage._incr_get(self.con), st)
            norm = [" ".join(s.split()) for s in stmts]
            self.assertEqual(len([s for s in norm if "max(rowid)" in s and "count(*)" in s]), 1,
                             "别的连接提交过：必须重新探针")
            self.assertEqual(st.last_rowid, 2)
            self.assertEqual(st.ap_sess_agg["s1"][1], 2)
            del stmts[:]
            self.assertIs(zusage._incr_get(self.con), st)   # 此后库未变：短路
            self.assertFalse(any("count(*)" in s for s in stmts))
        finally:
            self.con.set_trace_callback(None)
        con2 = sqlite3.connect(self.db_path)
        con2.row_factory = sqlite3.Row
        self.addCleanup(con2.close)
        stmts2 = []
        con2.set_trace_callback(stmts2.append)
        try:
            self.assertIs(zusage._incr_get(con2), st)
            norm2 = [" ".join(s.split()) for s in stmts2]
            self.assertEqual(len([s for s in norm2 if "max(rowid)" in s and "count(*)" in s]), 1,
                             "换了连接对象：即使库没变也必须重新探针")
        finally:
            con2.set_trace_callback(None)


    def _beyond_ttl(self, con=None):
        """把墙钟拨过周期重建时限再取态（返回取到的状态对象）。"""
        later = (int(datetime.now().timestamp() * 1000) + zusage._INCR_REBUILD_MS + 1000) / 1000.0
        with mock.patch.object(zusage.time, "time", return_value=later):
            return zusage._incr_get(con or self.con)

    def test_untouched_predicate_needs_all_stamps_same_connection_and_no_delta(self):
        """_untouched_since_full_scan 的五个条件逐个钉死（白盒）。应用过增量、扫描前读到的戳与建态前的戳
        任何一个对不上、换了连接对象、或根本没读到戳，都必须判「不成立」——照旧重建。
        （变异：去掉 delta_applied 判断，或只比对建态戳不比对扫描戳，本用例变红。）"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        st = zusage._incr_get(self.con)
        stamp = zusage._db_change_stamp(self.con)
        st.create_dv, st.create_changes = stamp
        st.scan_dv, st.scan_changes = stamp
        st.scan_con = self.con
        st.delta_applied = False
        self.assertTrue(st._untouched_since_full_scan(self.con, stamp))
        st.delta_applied = True
        self.assertFalse(st._untouched_since_full_scan(self.con, stamp), "应用过增量就不算未触碰")
        st.delta_applied = False
        st.scan_dv -= 1                       # 扫描之后有过提交：现在的戳比扫描前的新
        self.assertFalse(st._untouched_since_full_scan(self.con, stamp), "必须同时比对扫描前读到的戳")
        st.scan_dv, st.scan_changes = stamp
        st.create_changes += 1
        self.assertFalse(st._untouched_since_full_scan(self.con, stamp), "必须比对建态前读到的戳")
        st.create_dv, st.create_changes = stamp
        self.assertFalse(st._untouched_since_full_scan(self.con, (stamp[0] + 1, stamp[1])), "库变过")
        self.assertFalse(st._untouched_since_full_scan(self.con, None), "没读到戳按未知处理")
        other = sqlite3.connect(self.db_path)
        self.addCleanup(other.close)
        self.assertFalse(st._untouched_since_full_scan(other, stamp), "换了连接对象不算")

    def test_periodic_rebuild_is_skipped_while_database_stays_untouched(self):
        """库自建态探针之前以来没有任何连接提交、本连接没写过、本状态没应用过增量行：到期的周期重建是
        纯重复（全量重建读到的行、探针三项、covers 都与当初相同），状态对象续期复用、结果逐项不变
        （变异：去掉跳过，assertIs 变红——每 5 分钟白付一次全量冷建）。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        self._snapshot_all(now_ms, t0)
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        before = self._snapshot_all(now_ms, t0)
        for _ in range(3):                      # 连续三个周期都续期
            self.assertIs(self._beyond_ttl(), st)
        self._clear_outer_caches()
        self.assertEqual(self._snapshot_all(now_ms, t0), before)
        self.assertEqual(self._snapshot_all(now_ms, t0),
                         self._snapshot_all(now_ms, t0))

    def test_periodic_rebuild_still_happens_after_delta_or_any_commit(self):
        """跳过的每一个前提被打破都必须照旧重建：应用过增量行、别的连接提交过（哪怕还没同步到）、
        本连接写过（原地改写旧行这类探针看不见的改动正是周期重建要兜的）、换了连接对象。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)

        def fresh(tag):
            for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
                         "_SPEED_CACHE", "_SPEED_WM", "_SPEED_META", "_DAYS_CACHE", "_DAYS_WM",
                         "_INCR_STATES"):
                getattr(zusage, name).clear()
            zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
            self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", (tag, "p1", "/tmp/p1", None, tag))
            _insert_usage(self.con, tag + "-u1", tag, "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
            self._snapshot_all(now_ms, t0)
            st = zusage._incr_get(self.con)
            st._ensure_unified(self.con)
            return st

        # 1) 应用过增量行
        st = fresh("s1")
        _insert_usage(self.con, "s1-u2", "s1", "t2", st=t0 + 2000, ft=t0 + 2100, ct=t0 + 3100)
        self.assertIs(zusage._incr_get(self.con), st)
        self.assertEqual(st.last_rowid, 2)
        self.assertIsNot(self._beyond_ttl(), st, "应用过增量：到期照旧重建")
        # 2) 别的连接提交过、本状态还没同步到
        st = fresh("s2")
        other = sqlite3.connect(self.db_path)
        other.row_factory = sqlite3.Row
        self.addCleanup(other.close)
        _insert_usage(other, "s2-u2", "s2", "t2", st=t0 + 2000, ft=t0 + 2100, ct=t0 + 3100)
        rebuilt = self._beyond_ttl()
        self.assertIsNot(rebuilt, st, "别的连接提交过：到期照旧重建")
        self.assertEqual(rebuilt.last_rowid,
                         self.con.execute("select max(rowid) from model_usage").fetchone()[0])
        rebuilt._ensure_unified(self.con)
        self.assertEqual(rebuilt.ap_sess_agg["s2"][1], 2)
        # 3) 本连接原地改写旧行（探针三项不变，增量路径看不见）→ 到期重建后必须是新值
        st = fresh("s3")
        self.con.execute("update model_usage set output_tokens=777 where id=?", ("s3-u1",))
        self.con.commit()
        self.assertIs(zusage._incr_get(self.con), st)
        self.assertEqual(st.ap_sess_agg["s3"][3], 200, "旧行原地改写：增量路径按设计看不见")
        rebuilt = self._beyond_ttl()
        self.assertIsNot(rebuilt, st, "本连接写过：到期照旧重建")
        rebuilt._ensure_unified(self.con)
        self.assertEqual(rebuilt.ap_sess_agg["s3"][3], 777)
        # 4) 换了连接对象：不同连接的 data_version 不可比，不做跳过
        st = fresh("s4")
        con2 = sqlite3.connect(self.db_path)
        con2.row_factory = sqlite3.Row
        self.addCleanup(con2.close)
        self.assertIsNot(self._beyond_ttl(con2), st, "换了连接对象：照旧重建")
        # 5) 应用过增量后核心块被重新全量扫描：不得把「应用过增量」的标记清掉（速度历史/按日两块仍是
        #    首扫＋增量），到期照旧重建
        st = fresh("s5")
        _insert_usage(self.con, "s5-u2", "s5", "t2", st=t0 + 2000, ft=t0 + 2100, ct=t0 + 3100)
        self.assertIs(zusage._incr_get(self.con), st)
        self.assertTrue(st.delta_applied)
        st.ready.discard("today")
        st._ensure_unified(self.con)
        self.assertIn("today", st.ready)
        self.assertTrue(st.delta_applied, "核心块重扫不得重置增量标记")
        self.assertIsNot(self._beyond_ttl(), st)


    def test_day_rollover_rebuilds_even_when_database_stays_untouched(self):
        """跨自然日不在「库未触碰则跳过周期重建」之列：库没变也必须重建，否则今日窗口与按日速度桶停在
        昨天（逐帧输出对拍抓到过一次：跳过分支没把日期闸门排除在外）。变异：把日期闸门并回可跳过的
        分支，本用例变红。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        self._snapshot_all(now_ms, t0)
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)                      # 走统一冷建，记下全表扫描的变化戳
        self.assertIs(self._beyond_ttl(), st, "同一天内、库未变：周期重建可以跳过")
        tomorrow = datetime.fromtimestamp(now_ms / 1000.0) + timedelta(days=1)
        next_day = datetime(tomorrow.year, tomorrow.month, tomorrow.day)
        later = (next_day + timedelta(hours=1)).timestamp()
        with mock.patch.object(zusage, "_day_start", return_value=next_day), \
                mock.patch.object(zusage.time, "time", return_value=later):
            st2 = zusage._incr_get(self.con)
            self._clear_outer_caches()
            incr = self._snapshot_all(now_ms, t0)
        self.assertIsNot(st2, st, "跨自然日必须重建，不得沿用昨天的状态")
        self.assertEqual(st2.today_date, next_day.date())
        self.assertEqual(incr["today"][0], 0, "新的一天：今日用量从 0 重新开始")
        self.assertEqual(incr["today"][2], 0)
        self._clear_outer_caches()
        with mock.patch.object(zusage, "_day_start", return_value=next_day), \
                mock.patch.object(zusage, "_incr_get", return_value=None):
            full = self._snapshot_all(now_ms, t0)
        self.assertEqual(incr, full, "跨日后的增量结果与关闭增量的全量路径逐项相等")


    def _read_only(self):
        """模拟 serve 的读连接：本连接从不写库（total_changes 恒 0）；夹具连接 self.con 是唯一的写入方。"""
        con = sqlite3.connect(self.db_path)
        con.row_factory = sqlite3.Row
        self.assertEqual(con.total_changes, 0)
        self.addCleanup(con.close)
        return con

    def test_probe_skip_requires_same_connection_object_on_read_only_connections(self):
        """生产形态：泵的连接只读，所有写入走别的连接。读连接记住变化戳之后别的连接提交一行；serve 空闲 60 秒
        后重连，新连接的 (data_version, total_changes) 与记住的戳**数值完全相同**（新连接从初值起算，
        没见过那次提交）——此时只剩「同一个连接对象」这一道闸。新连接的第一次 sync 必须重新探针并前进
        水位。（变异：去掉 `con is self.probe_con`，本用例变红。同文件其余用例的主连接自己写过库，戳靠
        total_changes 就已经不等，杀不死这个变异。）"""
        writer = self.con
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 120)
        writer.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(writer, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        reader = self._read_only()
        st = zusage._incr_get(reader)
        st._ensure_unified(reader)
        self.assertIs(zusage._incr_get(reader), st)             # 建态后的第一次 sync：完整探针并记下变化戳
        self.assertEqual((st.last_rowid, st.ap_sess_agg["s1"][1]), (1, 1))
        remembered = (st.probe_dv, st.probe_changes)
        _insert_usage(writer, "u2", "s1", "t2", st=t0 + 2000, ft=t0 + 2100, ct=t0 + 3100)   # 别的连接提交
        reader2 = self._read_only()                              # serve 空闲回收后的新连接对象
        self.assertEqual(zusage._db_change_stamp(reader2), remembered,
                         "前提：新连接的戳与记住的戳数值相同，只有连接对象能区分")
        stmts = []
        reader2.set_trace_callback(stmts.append)
        try:
            self.assertIs(zusage._incr_get(reader2), st)
        finally:
            reader2.set_trace_callback(None)
        self.assertEqual(len([s for s in stmts if "count(*)" in s]), 1, "新连接的第一次 sync 必须重新探针")
        self.assertEqual((st.last_rowid, st.ap_sess_agg["s1"][1]), (2, 2), "空闲期间别的连接提交的行必须被看到")
        self.assertIs(st.probe_con, reader2)

    def test_periodic_rebuild_skip_requires_same_connection_object_on_read_only_connections(self):
        """同一形态下的周期重建：别的连接原地改写旧行（探针三项不变）→ 换一条新连接 → 到期。周期重建必须照做，
        5 分钟的陈旧上界对所有改动类型保留。（变异：去掉 `con is self.scan_con`，本用例变红。）"""
        writer = self.con
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 120)
        writer.execute("INSERT INTO session VALUES (?,?,?,?,?)", ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(writer, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        reader = self._read_only()
        st = zusage._incr_get(reader)
        st._ensure_unified(reader)
        writer.execute("update model_usage set output_tokens=777 where id=?", ("u1",))   # 原地改写：探针三项不变
        writer.commit()
        reader2 = self._read_only()
        self.assertEqual(zusage._db_change_stamp(reader2), (st.create_dv, st.create_changes),
                         "前提：新连接的戳与建态/扫描时记下的戳数值相同")
        rebuilt = self._beyond_ttl(reader2)
        self.assertIsNot(rebuilt, st, "换过连接对象：到期重建不得跳过")
        rebuilt._ensure_unified(reader2)
        self.assertEqual(rebuilt.ap_sess_agg["s1"][3], 777, "旧行的原地改写必须被周期重建兜住")


def _insert_running(con, uid, sid, tid, st=1000):
    """宿主形态：请求开始，running 行入库（completed_at / 首字尚未落）。"""
    con.execute(
        "INSERT INTO model_usage (id, session_id, turn_id, model_id, provider_id, status,"
        " query_source, input_tokens, output_tokens, started_at)"
        " VALUES (?, ?, ?, 'glm-4.5', 'account:glm', 'running', 'main_turn', 1000, 0, ?)",
        (uid, sid, tid, st),
    )
    con.commit()


def _complete_running(con, uid, ct=9999):
    """宿主形态：请求完成是 UPDATE——状态翻转（completed/cancelled/error），rowid 不动。
    首字缺省补齐，保证完成后速度窗口有效。"""
    con.execute(
        "UPDATE model_usage SET status='completed', completed_at=?, duration_ms=2000,"
        " time_to_first_token_ms=500, first_token_at=started_at + 500 WHERE id=?",
        (ct, uid),
    )
    con.commit()


class IncrementalFlipTests(unittest.TestCase):
    """UPDATE 形态的翻转：宿主请求完成把 running 行改成 completed/cancelled/error，rowid、
    count(*)、顶端行 id 都不变，sync 的三项水位判定看不见它，该轮要等周期重建（≤5 分钟）才进
    各数据面。修法在合并探针里并入第四个标量——翻转窗口（_flip_window，尾部回看）内已离开
    running 的行数——相对建态 / 上次水位推进时的基线变了即判定失效，走既有的全量重建路径。
    契约：翻转当帧即被拾取、恰好重建一次、翻转后各数据面 == 全量重建；新行（含直接 completed
    的短请求）仍走增量不重建；未变化短路照旧不发探针；探针仍是一条语句、翻转计数不另发语句。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db_path = os.path.join(self.tmp.name, "db.sqlite")
        self.con = _make_db(self.db_path)
        self.addCleanup(self.con.close)
        zusage._INCR_STATES.clear()
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())

    def _clear(self):
        for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
                     "_SPEED_CACHE", "_SPEED_WM", "_SPEED_META", "_DAYS_CACHE", "_DAYS_WM"):
            getattr(zusage, name).clear()

    def _frames(self, now_ms, t0):
        """当前库的全部增量数据面（模块函数内部走 _incr_get 的真实 sync 路径）。"""
        day = zusage._day_start(datetime.fromtimestamp(t0 / 1000.0))
        s_ms, e_ms = zusage._epoch_ms(day), zusage._epoch_ms(day + timedelta(days=1))
        return {
            "scan": sorted(tuple(r) for r in zusage._scan_session_ids(self.con)),
            "fbk": zusage._provider_fallback_uncached(self.con),
            "today": tuple(zusage._today_usage(self.con, s_ms, e_ms)),
            "ap": zusage._all_projects_usage(self.con),
            "sh": zusage._speed_history(self.con),
            "sd": _unpack_sd(zusage._speed_days(self.con)),
        }

    def _seed(self, t0):
        self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)",
                         ("s1", "p1", "/tmp/p1", None, "s1"))
        _insert_usage(self.con, "u1", "s1", "t1", st=t0, ft=t0 + 100, ct=t0 + 1100)
        _insert_usage(self.con, "u2", "s1", "t2", st=t0 + 2000, ft=t0 + 2100, ct=t0 + 3100)

    def test_flip_is_picked_up_and_matches_full_rebuild(self):
        """running 行先走增量入库；完成时的 UPDATE 当帧被拾取——状态整体重建（新对象），
        各数据面与禁用增量的全量路径逐项相等（不等周期重建兜底）。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self._seed(t0)
        self._frames(now_ms, t0)
        st1 = zusage._incr_get(self.con)
        _insert_running(self.con, "u3", "s1", "t3", st=t0 + 4000)
        self._clear()
        self._frames(now_ms, t0)
        st2 = zusage._incr_get(self.con)
        self.assertIs(st2, st1, "新行走增量路径，状态对象不换")
        self.assertEqual(st2.last_rowid, 3)
        _complete_running(self.con, "u3", ct=t0 + 6000)
        self._clear()
        incr = self._frames(now_ms, t0)
        st3 = zusage._incr_get(self.con)
        self.assertIsNot(st3, st2, "UPDATE 形态的翻转必须判定失效并全量重建")
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self._clear()
            full = self._frames(now_ms, t0)
        self.assertEqual(incr, full)

    def test_flip_rebuilds_exactly_once_then_settles(self):
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self._seed(t0)
        self._frames(now_ms, t0)
        rebuilds = []
        real = zusage._IncrState.__init__

        def counting(state, *a, **k):
            rebuilds.append(1)
            real(state, *a, **k)

        with mock.patch.object(zusage._IncrState, "__init__", counting):
            _insert_running(self.con, "u3", "s1", "t3", st=t0 + 4000)
            self._clear()
            self._frames(now_ms, t0)
            self.assertEqual(rebuilds, [], "生成期间的新行走增量，不重建")
            _complete_running(self.con, "u3", ct=t0 + 6000)
            self._clear()
            self._frames(now_ms, t0)
            self.assertEqual(len(rebuilds), 1, "翻转恰好触发一次全量重建")
            for _ in range(5):                       # 稳态：之后每次刷新都走短路 / 增量
                self._clear()
                self._frames(now_ms, t0)
            self.assertEqual(len(rebuilds), 1, "稳态刷新零重建")

    def test_new_completed_row_does_not_count_as_flip(self):
        """短请求直接落 completed：经 delta 路径计入，不得被误判成翻转而重建。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self._seed(t0)
        self._frames(now_ms, t0)
        rebuilds = []
        real = zusage._IncrState.__init__

        def counting(state, *a, **k):
            rebuilds.append(1)
            real(state, *a, **k)

        with mock.patch.object(zusage._IncrState, "__init__", counting):
            self.con.execute("INSERT INTO session VALUES (?,?,?,?,?)",
                             ("s2", "p1", "/tmp/p1", None, "s2"))
            _insert_usage(self.con, "u3", "s2", "t1", st=t0 + 4000, ft=t0 + 4500, ct=t0 + 5000)
            self._clear()
            frames = self._frames(now_ms, t0)
        self.assertEqual(rebuilds, [], "新增一条已完成行不是翻转")
        self.assertEqual(frames["today"][0], 3)

    def test_running_to_cancelled_also_rebuilds(self):
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self._seed(t0)
        self._frames(now_ms, t0)
        rebuilds = []
        real = zusage._IncrState.__init__

        def counting(state, *a, **k):
            rebuilds.append(1)
            real(state, *a, **k)

        with mock.patch.object(zusage._IncrState, "__init__", counting):
            _insert_running(self.con, "u3", "s1", "t3", st=t0 + 4000)
            self._clear()
            self._frames(now_ms, t0)
            self.con.execute("UPDATE model_usage SET status='cancelled' WHERE id='u3'")
            self.con.commit()
            self._clear()
            self._frames(now_ms, t0)
            self.assertEqual(len(rebuilds), 1, "cancelled 同样是三项探针看不见的翻转")

    def test_flip_probe_stays_one_statement_and_untouched_stays_silent(self):
        """翻转检测不得增加往返：库变过（值保持的 UPDATE 形态）时合并探针照发且仍是一条，
        翻转计数并在其中；库逐字节未变时短路照旧，不发任何 count(*)/max(rowid) 语句。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self._seed(t0)
        self._frames(now_ms, t0)
        st = zusage._incr_get(self.con)              # 首次 sync：完整探针并记下变化戳
        self.con.execute(
            "UPDATE model_usage SET time_to_first_token_ms=499 WHERE id='u1'")
        self.con.commit()                            # 写计数前进、行号/行数/锚点/翻转计数都不变
        stmts = []
        self.con.set_trace_callback(stmts.append)
        try:
            self.assertIs(zusage._incr_get(self.con), st)
            norm = [" ".join(s.split()) for s in stmts]
            probes = [s for s in norm if "max(rowid)" in s and "count(*)" in s]
            self.assertEqual(len(probes), 1, "库变过：合并探针必须照发，且仍合并为一条：%r" % norm)
            self.assertIn("status != 'running'", probes[0], "翻转探针必须在同一条合并语句里")
            self.assertEqual(sum("status != 'running'" in s for s in norm), 1,
                             "翻转计数不得另发一条语句：%r" % norm)
            del stmts[:]
            self.assertIs(zusage._incr_get(self.con), st)   # 此后库未变：短路
            self.assertFalse(any("count(*)" in s or "max(rowid)" in s for s in stmts),
                             "库未变：不得再做探针")
        finally:
            self.con.set_trace_callback(None)

    def test_flip_window_skips_trailing_running_rows(self):
        """窗口起点跳过尾部尚不是终态的行（它们之后会翻转）；建态基线取自同一次回看
        （_incr_get 落在状态上），探针标量对着基线比对捕获其后的翻转。水位推进重定基线时，
        已终态的行不会再变，起点越过它。"""
        now_ms = int(datetime.now().timestamp() * 1000)
        t0 = _anchor(now_ms, 30)
        self._seed(t0)
        _insert_running(self.con, "u3", "s1", "t3", st=t0 + 4000)
        _insert_running(self.con, "u4", "s1", "t4", st=t0 + 5000)
        self.assertEqual(zusage._flip_window(self.con, 4), (2, 0),
                         "窗口起点停在最后一张终态行：running 行之后会翻转")
        st = zusage._incr_get(self.con)
        self.assertEqual((st.flip_base_rowid, st.flip_done), (2, 0),
                         "建态基线取自同一次回看，不另发计数语句")
        _complete_running(self.con, "u3", ct=t0 + 6000)
        self.assertEqual(zusage._flip_window(self.con, 4), (3, 0),
                         "水位推进时重定基线：已终态的行不会再变，起点越过它")
        row = self.con.execute(
            "select count(*) from model_usage where rowid > ? and status != 'running'",
            (st.flip_base_rowid,)).fetchone()
        self.assertNotEqual(row[0], st.flip_done, "建态基线之下的翻转由探针标量捕获")


if __name__ == "__main__":
    unittest.main()
