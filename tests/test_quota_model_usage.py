# -*- coding: utf-8 -*-
"""quota-usage 子命令（PROTOCOL-FREEZE-v1 §3.1，P2A 归属与指标聚合）的隔离回归。

全部用合成内存库 / scratch 文件库（HOME 指向空目录，ZCODE_SESSION_DB_PATH 钉库），
绝不读真实用量库。覆盖验收 ID：DATA-01~04（按行去重/NULL 与矛盾字段/来源分项/
速率加权）、PER-01（半开边界）、ID-01（provider-local 无身份推断 + models 过滤）、
COST-01（分组/tier/币种）、SEC-01（白名单校验与注入不变量）、CACHE-02（迟到插入
可见与 empty→ok）、EXPLAIN QUERY PLAN 索引范围断言、10k/100k 功能+计时、CLI
子进程契约（stdout 首行 JSON、退出码 0）与生成窗内联与 _ud_row_rate 的漂移守卫。
"""
import contextlib
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import zusage  # noqa: E402

ZUSAGE = Path(__file__).resolve().parents[1] / "zusage.py"
T0 = 1_700_000_000_000   # 固定纪元，不依赖 now()
PROVIDER = "prov-x"

_RANGE_KEYS = {"status", "requests", "total", "input", "output", "cacheRead",
               "cacheWrite", "reasoning", "ratedRequests", "ratedOutput",
               "ratedGenMs", "observedFromMs", "observedToMs", "anomalyRows", "cost"}
_TOP_KEYS = {"v", "ok", "asOfMs", "providerRows", "providerFirstAt",
             "providerLastAt", "ranges"}

# CliTests 的子进程最小环境（tests/test_usage_detail.py 同款）：HOME 与 USERPROFILE
# 一并指向夹具（Windows 的 Path.home() 只认 USERPROFILE/HOMEPATH）。
_KEEP_ENV = ("PATH", "SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP")
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

_SCHEMA = """
CREATE TABLE model_usage (
    id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, query_source TEXT,
    provider_id TEXT, model_id TEXT, status TEXT,
    started_at INTEGER, first_token_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, time_to_first_token_ms INTEGER,
    input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
    cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER,
    computed_total_tokens INTEGER, retry_count INTEGER
);
CREATE INDEX model_usage_started_model_idx ON model_usage(started_at, provider_id, model_id);
"""

_COLS = ("id, session_id, turn_id, query_source, provider_id, model_id, status,"
         " started_at, first_token_at, completed_at, duration_ms,"
         " time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,"
         " cache_read_input_tokens, cache_creation_input_tokens,"
         " computed_total_tokens, retry_count")


def fresh_con():
    con = sqlite3.connect(":memory:")
    con.executescript(_SCHEMA)
    return con


def add_row(con, rid, provider=PROVIDER, model="glm-5.3", status="completed",
            source="main_turn", turn="t1", started=None, first=None,
            completed=None, inp=1000, out=200, reas=0, cr=100, cw=50,
            total=None, retry=0):
    if started is None:
        started = T0
    if completed is None:
        completed = started + 2000
    if first is None:
        first = started + 500
    if total is None and inp is not None:
        total = inp + out   # inp=None（NULL 行）时 total 保持 NULL
    con.execute(
        "INSERT INTO model_usage (" + _COLS + ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (rid, "s1", turn, source, provider, model, status, started, first,
         completed, 2000, 500, inp, out, reas, cr, cw, total, retry))


def make_req(ranges, provider=PROVIDER, models=None, as_of=None):
    if as_of is None:
        as_of = max(r["endMs"] for r in ranges if r["endMs"] is not None)
    req = {"v": 1, "provider": provider, "asOfMs": as_of, "ranges": ranges}
    if models is not None:
        req["models"] = models
    return req


def rng(rid, start, end):
    return {"id": rid, "startMs": None if start is None else T0 + start,
            "endMs": T0 + end}


class QuotaModelUsageTests(unittest.TestCase):
    def setUp(self):
        self.con = fresh_con()

    def query(self, req, con=None):
        return zusage.quota_usage_json(req, con=self.con if con is None else con)

    # ------------------------------------------------------------------
    # DATA-01：一行=一次请求；不按 turn_id 去重、不乘 retry_count
    # ------------------------------------------------------------------
    def test_data01_row_per_request_dedup(self):
        # 同 turn_id 下：主代理、子代理、嵌套 workflow_child、并行第二次请求、
        # 重试行（retry_count=2）。全部按行计入。
        add_row(self.con, "r1", turn="t1", source="main_turn", inp=100, out=10, total=110)
        add_row(self.con, "r2", turn="t1", source="subagent", inp=200, out=20, total=220)
        add_row(self.con, "r3", turn="t1", source="workflow_child", inp=300, out=30, total=330)
        add_row(self.con, "r4", turn="t1", source="main_turn", inp=400, out=40, total=440)
        add_row(self.con, "r5", turn="t1", source="main_turn", inp=500, out=50,
                total=550, retry=2)
        # 失败/取消行不得计入任何和值；provider 不匹配的行也不计入。
        add_row(self.con, "x1", status="error", inp=9999, out=9999, total=19998)
        add_row(self.con, "x2", provider="other", inp=8888, out=8888, total=17776)
        res = self.query(make_req([rng("w", 0, 10000)]))
        w = res["ranges"]["w"]
        self.assertEqual(w["status"], "ok")
        self.assertEqual(w["requests"], 5)
        self.assertEqual(w["total"], 110 + 220 + 330 + 440 + 550)
        self.assertEqual(w["input"], 100 + 200 + 300 + 400 + 500)
        self.assertEqual(w["output"], 10 + 20 + 30 + 40 + 50)
        self.assertEqual(res["providerRows"], 5)
        self.assertEqual(res["providerFirstAt"], T0 + 2000)
        self.assertEqual(res["providerLastAt"], T0 + 2000)

    # ------------------------------------------------------------------
    # DATA-02：NULL 列、合法 0、矛盾字段（anomalyRows）
    # ------------------------------------------------------------------
    def test_data02_null_zero_and_anomaly(self):
        # NULL 列 = 可证零（Σ 跳过），不双计不崩
        add_row(self.con, "n1", inp=None, out=None, reas=None, cr=None, cw=None,
                total=None)
        # 合法 0 有效
        add_row(self.con, "z1", inp=0, out=0, reas=0, cr=0, cw=0, total=0)
        # computed_total 独立取列值（不按 in+out 重算）
        add_row(self.con, "c1", inp=10, out=20, total=999, cr=0, cw=0)
        # 矛盾：cacheRead+cacheWrite>input → anomalyRows
        add_row(self.con, "a1", inp=10, out=5, cr=8, cw=5, total=15)
        # 矛盾：output<0 → anomalyRows（Σ 原样累加不钳制）；缓存清零以隔离分支
        add_row(self.con, "a2", inp=10, out=-5, total=5, cr=0, cw=0)
        res = self.query(make_req([rng("w", 0, 10000)]))
        w = res["ranges"]["w"]
        self.assertEqual(w["requests"], 5)
        self.assertEqual(w["input"], 0 + 0 + 10 + 10 + 10)
        self.assertEqual(w["output"], 0 + 0 + 20 + 5 - 5)
        self.assertEqual(w["total"], 0 + 0 + 999 + 15 + 5)
        self.assertEqual(w["reasoning"], 0)
        self.assertEqual(w["anomalyRows"], 2)
        self.assertEqual(w["status"], "ok")

    # ------------------------------------------------------------------
    # DATA-03：不同 query_source 的分项都能取到（统一范围=全行集）
    # ------------------------------------------------------------------
    def test_data03_source_breakdown_via_cost(self):
        add_row(self.con, "m1", source="main_turn", model="glm-5.3",
                inp=100, out=10, cr=50, cw=10)
        add_row(self.con, "s1", source="subagent", model="kimi-k3",
                inp=200, out=20, cr=0, cw=0)
        add_row(self.con, "c1", source="compact", model="gpt-6.1",
                inp=300, out=30, cr=10, cw=5)
        res = self.query(make_req([rng("w", 0, 10000)]))
        w = res["ranges"]["w"]
        self.assertEqual(w["requests"], 3)
        self.assertEqual(w["input"], 600)
        self.assertEqual(w["cacheRead"], 60)
        self.assertEqual(w["cacheWrite"], 15)
        cost = {e["model"]: e for e in w["cost"]}
        self.assertEqual(cost["glm-5.3"]["input"], 100)
        self.assertEqual(cost["kimi-k3"]["input"], 200)
        self.assertEqual(cost["gpt-6.1"]["input"], 300)
        self.assertEqual(cost["glm-5.3"]["cacheRead"], 50)
        # models 过滤可以单独取一个来源的模型
        res2 = self.query(make_req([rng("w", 0, 10000)], models=["kimi-k3"]))
        self.assertEqual(res2["ranges"]["w"]["requests"], 1)
        self.assertEqual(res2["ranges"]["w"]["input"], 200)

    # ------------------------------------------------------------------
    # DATA-04：速率加权分量（主/子一致）；无效样本不冒充 0
    # ------------------------------------------------------------------
    def test_data04_rate_weighted_and_invalid(self):
        # r1: 100 tok / 1000ms（main_turn 首字窗）；r2: 900 tok / 3000ms（subagent）；
        # r3: output=0 → 无效样本（不计 rated 分量，但 requests 计 1）
        add_row(self.con, "r1", completed=T0 + 1100, started=T0, first=T0 + 100,
                out=100)
        add_row(self.con, "r2", source="subagent", completed=T0 + 3300,
                started=T0 + 100, first=T0 + 300, out=900)
        add_row(self.con, "r3", completed=T0 + 4400, started=T0 + 400,
                first=T0 + 4300, out=0)
        res = self.query(make_req([rng("w", 0, 10000), rng("dead", 4000, 4500)]))
        w = res["ranges"]["w"]
        self.assertEqual(w["requests"], 3)
        self.assertEqual(w["ratedRequests"], 2)
        self.assertEqual(w["ratedOutput"], 1000)
        self.assertEqual(w["ratedGenMs"], 4000)   # 加权 250 t/s，主/子样本同集合
        d = res["ranges"]["dead"]   # 只有无效样本的区间
        self.assertEqual(d["requests"], 1)
        self.assertEqual(d["ratedRequests"], 0)
        self.assertEqual(d["ratedOutput"], 0)
        self.assertEqual(d["ratedGenMs"], 0)
        # 思考行（非 covers）默认 started_at 窗：gen = ct−st = 2500ms（首字窗 2000 也能评，
        # 但口径必须取 started 窗）
        add_row(self.con, "r4", model="glm-5.3", reas=10, out=300,
                started=T0 + 5000, first=T0 + 5500, completed=T0 + 7500)
        res2 = self.query(make_req([rng("w2", 0, 10000)]))
        w2 = res2["ranges"]["w2"]
        self.assertEqual(w2["ratedRequests"], 3)
        self.assertEqual(w2["ratedOutput"], 1300)
        self.assertEqual(w2["ratedGenMs"], 6500)

    def test_gen_window_parity_with_ud_row_rate(self):
        """漂移守卫：内联评分（_qu_inner 热循环）与 _ud_row_rate/_row_gen_ms 参考
        实现逐行对账——各生成窗形态（首字窗/思考 started 窗/Claude/缺首字/窗越界/
        零输出/ft>=ct）× 两个模型 family，rated 三分量必须全等。"""
        covers = zusage._provider_first_token_cover_rules(self.con, use_cache=False)
        cases = [
            dict(started=T0, first=T0 + 500, completed=T0 + 1500, out=10),        # 首字窗 1000ms
            dict(started=T0, first=T0 + 500, completed=T0 + 1500, out=10, reas=5),  # started 窗
            dict(started=T0, first=None, completed=T0 + 2500, out=10),            # 缺首字
            dict(started=T0, first=T0 + 2500, completed=T0 + 2600, out=10),       # 首字窗 <200ms
            dict(started=T0, first=T0 + 500, completed=T0 + 500 + 3_600_000, out=10),  # ≥1h
            dict(started=T0, first=T0 + 500, completed=T0 + 1500, out=0),         # 零输出
            dict(started=T0, first=T0 + 2000, completed=T0 + 1500, out=10),       # ft>=ct
        ]
        rid = 0
        for model in ("glm-5.3", "claude-opus-5-5"):
            for c in cases:
                rid += 1
                add_row(self.con, "p%d" % rid, model=model, reas=c.get("reas", 0),
                        out=c["out"], started=c["started"], first=c["first"],
                        completed=c["completed"])
        res = self.query(make_req([rng("w", -1000, 3_610_000)]))   # 盖住 ≥1h 用例的完成时刻
        got = res["ranges"]["w"]
        ref_n = ref_out = ref_gen = 0
        for rid, row in enumerate(self.con.execute(
                "SELECT started_at, first_token_at, completed_at, output_tokens,"
                " reasoning_tokens, model_id, provider_id FROM model_usage"), 1):
            d = {"started_at": row[0], "first_token_at": row[1],
                 "completed_at": row[2], "output_tokens": row[3],
                 "reasoning_tokens": row[4], "model_id": row[5],
                 "provider_id": row[6], "time_to_first_token_ms": 100}
            st = zusage._ud_row_rate(d, covers)
            if st["rated"]:
                ref_n += 1
                ref_out += st["output"]
                ref_gen += st["genMs"]
        self.assertEqual(got["ratedRequests"], ref_n)
        self.assertEqual(got["ratedOutput"], ref_out)
        self.assertEqual(got["ratedGenMs"], ref_gen)

    # ------------------------------------------------------------------
    # PER-01：半开 [start,end) 边界；跨边界归完成窗
    # ------------------------------------------------------------------
    def test_per01_half_open_boundaries(self):
        add_row(self.con, "b1", completed=T0 + 999)    # start−1ms：窗外
        add_row(self.con, "b2", completed=T0 + 1000)   # start：窗内
        add_row(self.con, "b2b", completed=T0 + 1000)  # 同毫秒第二行：也计（按行）
        add_row(self.con, "b3", completed=T0 + 1999)   # end−1ms：窗内
        add_row(self.con, "b4", completed=T0 + 2000)   # end：只归下一窗
        add_row(self.con, "c1", started=T0 + 1500, completed=T0 + 2500)  # 跨界 → 完成窗
        res = self.query(make_req([rng("w1", 1000, 2000), rng("w2", 2000, 3000)]))
        w1, w2 = res["ranges"]["w1"], res["ranges"]["w2"]
        self.assertEqual(w1["requests"], 3)   # b2 + b2b + b3（b1/b4 窗外）
        self.assertEqual(w1["observedFromMs"], T0 + 1000)
        self.assertEqual(w1["observedToMs"], T0 + 1999)
        self.assertEqual(w2["requests"], 2)   # b4 + c1（c1 started 在 w1 内也归完成窗）
        self.assertEqual(w2["observedFromMs"], T0 + 2000)
        self.assertEqual(w2["observedToMs"], T0 + 2500)
        # 每行只计一次：两窗 requests 之和 = 行数（无重复计）
        self.assertEqual(w1["requests"] + w2["requests"], 5)

    # ------------------------------------------------------------------
    # PER-03（重叠不相加）：5h/周/月/套餐窗互相重叠时，每个区间只按自己的
    # 半开范围独立聚合——外窗不把内窗再加一遍，同一行在每个命中窗各计一次。
    # ------------------------------------------------------------------
    def test_per03_overlapping_ranges_aggregate_independently(self):
        for i in range(5):    # 只落在外窗 day/week
            add_row(self.con, "o%d" % i, completed=T0 + 1000 + i)
        for i in range(3):    # 同时命中 day、fiveHour、week
            add_row(self.con, "b%d" % i, completed=T0 + 5000 + i)
        for i in range(2):    # 只落在外窗
            add_row(self.con, "x%d" % i, completed=T0 + 9000 + i)
        res = self.query(make_req([rng("day", 0, 10000), rng("fiveHour", 4000, 6000),
                                   rng("week", 0, 20000)]))
        day = res["ranges"]["day"]
        five = res["ranges"]["fiveHour"]
        week = res["ranges"]["week"]
        self.assertEqual(five["requests"], 3)
        self.assertEqual(five["total"], 3 * 1200)
        self.assertEqual(day["requests"], 10)
        self.assertEqual(week["requests"], 10, "外窗 = 自己范围内的行数，不是 day + fiveHour")
        self.assertEqual(week["total"], day["total"], "同范围同值：未把内窗叠加进外窗")
        self.assertEqual(day["output"], five["output"] + 7 * 200)

    # ------------------------------------------------------------------
    # QUI-C-03（协议 v1.3）：started_at NULL/0/负数的 completed 行必须计入
    # （SQL 三值逻辑下 `started_at>=?` 对 NULL 恒假，OR 子句补扫）
    # ------------------------------------------------------------------
    def test_qui_c03_nonpositive_started_rows_counted(self):
        for rid, st in (("n1", None), ("z0", 0), ("neg", -5)):
            self.con.execute(
                "INSERT INTO model_usage (" + _COLS + ")"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (rid, "s1", "t1", "main_turn", PROVIDER, "glm-5.3", "completed",
                 st, None, T0 + (1000 if rid == "n1" else 2000 if rid == "z0" else 3000),
                 0, None, 100, 10, 0, 0, 0, 110, 0))
        res = self.query(make_req([rng("w", 0, 10000)]))
        w = res["ranges"]["w"]
        self.assertEqual(w["requests"], 3)
        self.assertEqual(w["total"], 330)
        self.assertEqual(w["ratedRequests"], 0)   # 缺首字/无有效生成窗 → 不评分不冒充
        self.assertEqual(res["providerRows"], 3)

    def test_qui_c03_documented_blind_spot_beyond_margin(self):
        # 已知盲区（§3.1 v1.3）：started_at 早于 min(startMs)−72h 且 completed_at
        # 在窗内的行被索引下界截掉。此用例把盲区钉在文档口径上——余量或下界
        # 策略一变，这里必须跟着改而不是悄悄漂移。
        add_row(self.con, "old", started=T0 - 73 * 3600 * 1000,
                first=T0 - 73 * 3600 * 1000 + 500, completed=T0 + 1000,
                inp=100, out=10, total=110)
        add_row(self.con, "edge", started=T0 - 71 * 3600 * 1000,
                first=T0 - 71 * 3600 * 1000 + 500, completed=T0 + 2000,
                inp=200, out=20, total=220)
        res = self.query(make_req([rng("w", 0, 10000)]))
        w = res["ranges"]["w"]
        self.assertEqual(w["requests"], 1)   # 余量内的 edge 行；old 是登记盲区
        self.assertEqual(w["total"], 220)

    # ------------------------------------------------------------------
    # ID-01：provider-local 合并、无身份推断字段；models 过滤
    # ------------------------------------------------------------------
    def test_id01_provider_local_merge_no_identity_fields(self):
        # 同 provider_id 两批「账号时期」的行无法区分 → 只能按 provider 合并
        add_row(self.con, "era1", model="glm-5.3", inp=100, out=10, total=110)
        add_row(self.con, "era2", model="glm-5.3", inp=200, out=20, total=220)
        res = self.query(make_req([rng("w", 0, 10000)]))
        self.assertEqual(res["ranges"]["w"]["requests"], 2)
        self.assertEqual(res["ranges"]["w"]["total"], 330)
        # 输出结构不含任何身份推断字段：顶层与区间键集合逐字合同
        self.assertEqual(set(res.keys()), _TOP_KEYS)
        self.assertEqual(set(res["ranges"]["w"].keys()), _RANGE_KEYS)
        for e in res["ranges"]["w"]["cost"]:
            self.assertEqual(set(e.keys()), {"model", "requests", "total", "input",
                                             "output", "cacheRead", "cacheWrite",
                                             "amount", "currency", "tier"})
        text = json.dumps(res)
        for banned in ("account", "fingerprint", "epoch", "apiKey", "org"):
            self.assertNotIn(banned, text)
        # models 过滤生效（≤32 项合法）
        add_row(self.con, "k1", model="kimi-k3", inp=500, out=50, total=550)
        res2 = self.query(make_req([rng("w", 0, 10000)],
                                   models=["glm-5.3", "m" * 128] + ["m%d" % i for i in range(30)]))
        w2 = res2["ranges"]["w"]
        self.assertEqual(w2["requests"], 2)
        self.assertEqual(w2["total"], 330)
        self.assertEqual([e["model"] for e in w2["cost"]], ["glm-5.3"])

    # ------------------------------------------------------------------
    # COST-01（聚合层）：分组、tier 透传、币种原样分组不相加
    # ------------------------------------------------------------------
    def test_cost01_groups_tiers_and_canon(self):
        add_row(self.con, "e1", model="glm-5.3", inp=1_000_000, out=0, total=1_000_000)
        add_row(self.con, "f1", model="gpt-6.1", inp=1_000_000, out=0, total=1_000_000)
        add_row(self.con, "d1", model="totally-unknown-model-xyz", inp=1_000_000,
                out=0, total=1_000_000)
        # 同模型大小写两种写法 → 同组，canon 名保留大写更多者
        add_row(self.con, "e2", model="GLM-5.3", inp=500_000, out=0, total=500_000)
        res = self.query(make_req([rng("w", 0, 10000)]))
        cost = res["ranges"]["w"]["cost"]
        self.assertEqual(len(cost), 3)   # 三组各算各的，绝不并组相加
        by_model = {e["model"]: e for e in cost}
        self.assertEqual(by_model["GLM-5.3"]["tier"], "exact")
        self.assertEqual(by_model["GLM-5.3"]["requests"], 2)
        self.assertEqual(by_model["GLM-5.3"]["input"], 1_500_000)
        self.assertEqual(by_model["gpt-6.1"]["tier"], "fuzzy")
        self.assertEqual(by_model["totally-unknown-model-xyz"]["tier"], "default")
        for e in cost:
            self.assertEqual(e["currency"], "USD")
            self.assertIsInstance(e["amount"], float)
            self.assertGreater(e["amount"], 0.0)

    # ------------------------------------------------------------------
    # SEC-01：非法入参 → bad_request（退出码 0）；注入串不改变结果；无环境泄漏
    # ------------------------------------------------------------------
    def _cli(self, raw):
        return zusage.quota_usage_cli(raw)

    def test_sec01_bad_request_matrix(self):
        good_rng = {"id": "w", "startMs": 1, "endMs": 2}
        bads = [
            None, "", "   ", "{broken", "42", "[1]",
            json.dumps({"asOfMs": 1, "ranges": [good_rng]}),                # 缺 provider
            json.dumps({"provider": "", "asOfMs": 1, "ranges": [good_rng]}),
            json.dumps({"provider": "a' OR '1'='1", "asOfMs": 1, "ranges": [good_rng]}),
            json.dumps({"provider": "a;b--x", "asOfMs": 1, "ranges": [good_rng]}),
            json.dumps({"provider": "a b", "asOfMs": 1, "ranges": [good_rng]}),
            json.dumps({"provider": "a" * 121, "asOfMs": 1, "ranges": [good_rng]}),
            json.dumps({"provider": 123, "asOfMs": 1, "ranges": [good_rng]}),
            json.dumps({"provider": "p", "ranges": [good_rng]}),            # 缺 asOfMs
            json.dumps({"provider": "p", "asOfMs": True, "ranges": [good_rng]}),
            json.dumps({"provider": "p", "asOfMs": 1.5, "ranges": [good_rng]}),
            json.dumps({"provider": "p", "asOfMs": 1, "ranges": []}),        # 0 条
            json.dumps({"provider": "p", "asOfMs": 1,
                        "ranges": [{"id": "r%d" % i, "startMs": i, "endMs": i + 1}
                                   for i in range(13)]}),                   # 13 条
            json.dumps({"provider": "p", "asOfMs": 1, "ranges": [good_rng, good_rng]}),  # 重复 id
            json.dumps({"provider": "p", "asOfMs": 1,
                        "ranges": [{"id": "Bad", "startMs": 1, "endMs": 2}]}),
            json.dumps({"provider": "p", "asOfMs": 1,
                        "ranges": [{"id": "1abc", "startMs": 1, "endMs": 2}]}),
            json.dumps({"provider": "p", "asOfMs": 1,
                        "ranges": [{"id": "a" * 25, "startMs": 1, "endMs": 2}]}),
            json.dumps({"provider": "p", "asOfMs": 1,
                        "ranges": [{"id": "w", "startMs": 2, "endMs": 2}]}),   # end<=start
            json.dumps({"provider": "p", "asOfMs": 1,
                        "ranges": [{"id": "w", "startMs": 3, "endMs": 2}]}),
            json.dumps({"provider": "p", "asOfMs": 1,
                        "ranges": [{"id": "w", "startMs": None, "endMs": None}]}),  # endMs 须整数
            json.dumps({"provider": "p", "asOfMs": 1,
                        "ranges": [{"id": "w", "startMs": "1", "endMs": 2}]}),
            json.dumps({"provider": "p", "asOfMs": 1,
                        "ranges": [{"id": "w", "startMs": 1.5, "endMs": 2}]}),
            json.dumps({"provider": "p", "asOfMs": 1,
                        "ranges": [{"id": "w", "startMs": True, "endMs": 2}]}),
            json.dumps({"provider": "p", "asOfMs": 1,
                        "ranges": [{"id": "w", "endMs": 2}]}),                 # 缺 startMs（合法,null）→ 但缺 endMs 才非法
            json.dumps({"provider": "p", "asOfMs": 1, "ranges": [good_rng],
                        "models": ["m" * 129]}),
            json.dumps({"provider": "p", "asOfMs": 1, "ranges": [good_rng],
                        "models": ["m"] * 33}),
            json.dumps({"provider": "p", "asOfMs": 1, "ranges": [good_rng],
                        "models": [1]}),
            json.dumps({"provider": "p", "asOfMs": 1, "ranges": [good_rng],
                        "models": "glm-5.3"}),                                  # 非数组
            # 合法形状但 >4096 字节
            json.dumps({"provider": "p", "asOfMs": 1, "ranges": [good_rng],
                        "models": ["m" * 128] * 32}),
            json.dumps({"v": 2, "provider": "p", "asOfMs": 1, "ranges": [good_rng]}),
        ]
        # 「缺 startMs 且缺 endMs」单独构（上面第 27 条 startMs=null 合法）
        bads.append(json.dumps({"provider": "p", "asOfMs": 1, "ranges": [{"id": "w"}]}))
        for raw in bads:
            code, line, err = self._cli(raw)
            self.assertEqual(code, 0, raw)
            self.assertIsNone(err, raw)
            obj = json.loads(line)
            self.assertFalse(obj["ok"], raw)
            self.assertEqual(obj["status"], "bad_request", raw)
            self.assertNotIn("\n", line)

    def test_sec01_injection_cannot_widen_results(self):
        add_row(self.con, "r1", provider="p1", inp=10, out=1, total=11)
        add_row(self.con, "r2", provider="p2", inp=20, out=2, total=22)
        # 绑定参数精确匹配：p1 只回 p1 的行
        res = self.query(make_req([rng("w", 0, 10000)], provider="p1"))
        self.assertEqual(res["ranges"]["w"]["requests"], 1)
        self.assertEqual(res["ranges"]["w"]["total"], 11)
        # 形似注入但落在白名单内的合法 id / models：按字面绑定，不改变结果集
        res2 = self.query(make_req([rng("w", 0, 10000)], provider="p1--drop-table"))
        self.assertEqual(res2["ranges"]["w"]["status"], "empty")
        res3 = self.query(make_req([rng("w", 0, 10000)], provider="p1",
                                   models=["x') OR (1=1) OR ('"]))
        self.assertEqual(res3["ranges"]["w"]["status"], "empty")   # 未被放大成全行
        # 输出只含合同字段与数字，不携带路径/环境信息
        add_row(self.con, "r3", provider="p1", inp=10, out=1, total=11)
        text = json.dumps(self.query(make_req([rng("w", 0, 10000)], provider="p1")))
        self.assertNotIn("select", text.lower())
        self.assertNotIn("db.sqlite", text)
        self.assertNotIn("model_usage_started", text)

    # ------------------------------------------------------------------
    # CACHE-02：迟到插入的新行下次查询可见；empty ↔ ok 转换
    # ------------------------------------------------------------------
    def test_cache02_late_insert_visible_and_empty_ok(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "synth.db"
            wcon = sqlite3.connect(str(db))
            wcon.executescript(_SCHEMA)
            wcon.commit()

            def ro_query():
                con = sqlite3.connect(zusage._ro_db_uri(db), uri=True)
                try:
                    con.execute("PRAGMA query_only=ON")
                    return zusage.quota_usage_json(
                        make_req([rng("w", 0, 10000)]), con=con)
                finally:
                    con.close()

            res = ro_query()
            self.assertEqual(res["ranges"]["w"]["status"], "empty")
            self.assertEqual(res["ranges"]["w"]["requests"], 0)
            self.assertEqual(res["providerRows"], 0)
            self.assertIsNone(res["providerFirstAt"])
            # 迟到插入 → 下一次（全新只读连接）可见：empty → ok
            add_row(wcon, "late1", completed=T0 + 100)
            wcon.commit()
            res2 = ro_query()
            self.assertEqual(res2["ranges"]["w"]["status"], "ok")
            self.assertEqual(res2["ranges"]["w"]["requests"], 1)
            self.assertEqual(res2["providerRows"], 1)
            self.assertEqual(res2["providerFirstAt"], T0 + 100)
            # 其他 provider 的新行不串
            add_row(wcon, "late2", provider="other-p", completed=T0 + 200)
            wcon.commit()
            res3 = ro_query()
            self.assertEqual(res3["ranges"]["w"]["requests"], 1)
            self.assertEqual(res3["providerRows"], 1)
            wcon.close()

    # ------------------------------------------------------------------
    # CACHE-02（定价版本变化）：quota-usage 每次调用按当下价表现算，没有跨调用
    # 的费用缓存——价表代际推进（同步覆盖层更新）后，同一请求的下一次查询即
    # 反映新价。主进程/渲染端的新鲜窗（15s）到期后同样重建（bridge CACHE-01）。
    # ------------------------------------------------------------------
    def test_cache02_pricing_version_change_reflected_on_next_query(self):
        add_row(self.con, "p1", model="pricing-version-probe", inp=1_000_000,
                out=1_000_000, cr=0, cw=0)
        req = make_req([rng("w", 0, 10000)])
        tp = zusage._pricing
        self.assertIsNotNone(tp, "价表模块在场")
        saved_overlay, saved_path = tp._OVERLAY, tp._CACHE_PATH
        try:
            tp._CACHE_PATH = None      # 隔离：磁盘缓存文件不得覆盖本用例的覆盖层
            tp._OVERLAY = {"pricing-version-probe": {"input": 1.0, "output": 2.0,
                                                      "cache_read": 0.0, "cache_write": 0.0}}
            tp._bump_gen()
            v1 = self.query(req)["ranges"]["w"]["cost"]
            tp._OVERLAY = {"pricing-version-probe": {"input": 3.0, "output": 5.0,
                                                      "cache_read": 0.0, "cache_write": 0.0}}
            tp._bump_gen()
            v2 = self.query(req)["ranges"]["w"]["cost"]
        finally:
            tp._OVERLAY, tp._CACHE_PATH = saved_overlay, saved_path
            tp._bump_gen()
        self.assertEqual([e["amount"] for e in v1], [3.0])
        self.assertEqual([e["amount"] for e in v2], [8.0], "价表代际推进后金额随新价")
        for cost in (v1, v2):
            self.assertEqual(cost[0]["tier"], "exact")
            self.assertEqual(cost[0]["currency"], "USD")

    # ------------------------------------------------------------------
    # EXPLAIN QUERY PLAN：走 model_usage_started_model_idx，绝不全表 SCAN
    # ------------------------------------------------------------------
    def test_explain_index_range_scan(self):
        for models in (None, ["glm-5.3", "kimi-k3"]):
            req = make_req([rng("a", 0, 5000), rng("b", 5000, 10000),
                            {"id": "all", "startMs": None, "endMs": T0 + 10000}],
                           models=models)
            norm = zusage._qu_validate(req)
            sql, params = zusage._qu_scan_sql(norm)
            # 一次查询算完所有区间：SQL 文本只有一条（分箱在 Python）；
            # 唯一允许的 OR 是 QUI-C-03 的固定补扫片段——按区间展开的 OR 改写
            # 仍会被此处数量断言抓住。
            self.assertEqual(sql.count("select"), 1)
            self.assertEqual(sql.lower().count(" or "), 2)   # 仅补扫 (A or B or C) 的两处
            self.assertIn("m.started_at is null", sql.lower())
            plans = [tuple(r) for r in
                     self.con.execute("EXPLAIN QUERY PLAN " + sql, params).fetchall()]
            details = [p[-1] for p in plans]
            # QUI-C-03 后 OR 子句走 MULTI-INDEX OR（多条 SEARCH 行，允许）；
            # 只要有 SEARCH 且绝无「SCAN 无 INDEX」（= 全表扫）即合格。
            self.assertIn("SEARCH", " ".join(details), details)
            self.assertTrue(any("model_usage_started_model_idx" in d for d in details),
                            details)
            for d in details:   # _ud_probe_fullscan 同判据：SCAN 且无 INDEX = 全表扫
                self.assertFalse("SCAN" in d and "INDEX" not in d, details)
            self.assertEqual(len(params), 3 + (len(models) if models else 0))

    # ------------------------------------------------------------------
    # 入口与失败映射
    # ------------------------------------------------------------------
    def test_unavailable_when_db_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "nope" / "db.sqlite"
            orig = zusage.zcode_db_path
            zusage.zcode_db_path = lambda cfg=None: missing
            try:
                res = zusage.quota_usage_json(
                    make_req([rng("w", 0, 10000)]))
            finally:
                zusage.zcode_db_path = orig
        self.assertEqual(res, {"v": 1, "ok": False, "status": "unavailable",
                               "reason": "db_unavailable"})

    def test_cli_bad_input_is_contract_not_stderr(self):
        code, line, err = zusage.quota_usage_cli(None)
        self.assertEqual((code, err), (0, None))
        self.assertEqual(json.loads(line)["status"], "bad_request")
        code, line, err = zusage.quota_usage_cli("x" * 5000)
        self.assertEqual((code, err), (0, None))
        self.assertEqual(json.loads(line)["status"], "bad_request")

    def _spawn(self, arg, home, db=None):
        env = {key: os.environ[key] for key in _KEEP_ENV if key in os.environ}
        env.update({"HOME": str(home), "USERPROFILE": str(home)})
        if db is not None:
            env["ZCODE_SESSION_DB_PATH"] = str(db)
        return subprocess.run(
            [sys.executable, "-B", str(ZUSAGE), "quota-usage", arg],
            capture_output=True, encoding="utf-8", env=env, timeout=120,
            cwd=str(ZUSAGE.parent), creationflags=_NO_WINDOW)

    def test_cli_subprocess_single_line_contract(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            db = home / "synth.db"
            con = sqlite3.connect(str(db))
            con.executescript(_SCHEMA)
            add_row(con, "r1", completed=T0 + 1000)
            con.commit()
            con.close()
            req = make_req([rng("w", 0, 10000)])
            proc = self._spawn(json.dumps(req), home, db=db)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(proc.stderr, "")
            lines = proc.stdout.strip().splitlines()
            self.assertEqual(len(lines), 1)
            res = json.loads(lines[0])
            self.assertTrue(res["ok"])
            self.assertEqual(res["ranges"]["w"]["requests"], 1)
            # 缺参数与非法参数：仍是退出 0 + 契约 JSON
            proc2 = self._spawn("", home, db=db)
            self.assertEqual(proc2.returncode, 0)
            self.assertEqual(json.loads(proc2.stdout.strip())["status"], "bad_request")
            proc3 = self._spawn("{broken", home, db=db)
            self.assertEqual(proc3.returncode, 0)
            self.assertEqual(json.loads(proc3.stdout.strip())["status"], "bad_request")
            # 干净 HOME（无库）：unavailable 契约
            empty = home / "empty"
            empty.mkdir()
            proc4 = self._spawn(json.dumps(req), empty)
            self.assertEqual(proc4.returncode, 0)
            res4 = json.loads(proc4.stdout.strip())
            self.assertFalse(res4["ok"])
            self.assertEqual(res4["status"], "unavailable")
            self.assertEqual(res4["reason"], "db_unavailable")

    # ------------------------------------------------------------------
    # 性能：10k / 100k 合成库功能断言 + 计时（p50 基准另见证据目录 A04-bench）
    # ------------------------------------------------------------------
    def test_perf_10k_and_100k_functional(self):
        for n, cap_s in ((10_000, 8.0), (100_000, 20.0)):
            with self.subTest(rows=n):
                with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as stack:   # 先关连接、后删目录
                    db = Path(tmp) / "perf.db"
                    con = sqlite3.connect(str(db))
                    con.executescript(_SCHEMA)
                    rows = [_gen_row(i) for i in range(n)]
                    con.executemany(
                        "INSERT INTO model_usage (" + _COLS + ")"
                        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
                    con.commit()
                    con.close()
                    # 连接随 with 块关闭：若等 addCleanup 才关，Windows 上库文件还被占着、临时目录删不掉（WinError 32，每日巡检 WDA-248）
                    ro = stack.enter_context(contextlib.closing(sqlite3.connect(zusage._ro_db_uri(db), uri=True)))
                    req = make_req([
                        rng("w1", 0, 300000), rng("w2", 300000, 600000),
                        {"id": "all", "startMs": None, "endMs": T0 + 600000}])
                    t1 = time.perf_counter()
                    res = zusage.quota_usage_json(req, con=ro)
                    dt = time.perf_counter() - t1
                    exp = _expected(rows, PROVIDER)
                    got = res["ranges"]["all"]
                    self.assertTrue(res["ok"])
                    self.assertEqual(got["requests"], exp["requests"])
                    self.assertEqual(got["total"], exp["total"])
                    self.assertEqual(got["input"], exp["input"])
                    self.assertEqual(got["output"], exp["output"])
                    self.assertEqual(got["anomalyRows"], exp["anomalyRows"])
                    self.assertEqual(res["providerRows"], exp["provider_rows"])
                    self.assertLess(dt, cap_s)


# 10k/100k 性能夹具的确定性行生成与期望值（公式同源、路径不同：期望在纯 Python
# 重算，实现走 SQL 扫描 + 分箱）。
_MODELS = ["glm-5.3", "kimi-k3", "gpt-6.1"]


def _gen_row(i):
    provider = PROVIDER if i % 10 < 7 else "p%d" % (i % 5)
    model = _MODELS[i % 3]
    completed = T0 + (i * 1000) % 600000
    started = completed - 2000
    first = started + 900
    status = "completed" if i % 20 != 19 else "error"
    inp = (i % 97) + 30
    out = (i % 89) + 10
    cr = i % 50
    cw = i % 20
    return ("r%d" % i, "s%d" % i, "t", "main_turn", provider, model, status,
            started, first, completed, 2000, 900, inp, out, 0, cr, cw,
            inp + out, 0)


def _expected(rows, provider):
    exp = {"requests": 0, "total": 0, "input": 0, "output": 0,
           "anomalyRows": 0, "provider_rows": 0}
    for r in rows:
        if r[6] != "completed":
            continue
        if r[4] == provider:
            exp["provider_rows"] += 1
        if r[4] != provider:
            continue
        inp, out, cr, cw, tot = r[12], r[13], r[15], r[16], r[17]
        exp["requests"] += 1
        exp["total"] += tot
        exp["input"] += inp
        exp["output"] += out
        if cr + cw > inp or out < 0:
            exp["anomalyRows"] += 1
    return exp


if __name__ == "__main__":
    unittest.main()
