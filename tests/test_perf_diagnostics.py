# -*- coding: utf-8 -*-
"""P5 诊断规则（specs/04-diagnostics.md D01–D13）回归：T24/T25 边界与负向矩阵 + T26 E2E。

纯评测器直测（不经 DB）：样本边界 9/10/19/20/49/50、两子窗持续、负向（历史含当前、
单边越阈、未知错误不猜、短尖峰、覆盖不足降级）；CLI E2E 钉 13 规则信封形状、D06/D12
诚实 insufficient、T26 无网络（sys.addaudithook 拦 socket）与静音默认关（pull-only 无通知）。
"""
import json
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

zusage = load_module("perf_diag_zusage", ROOT / "zusage.py")
from tests.helpers import perf_fixture as fx  # noqa: E402

NOW = 1766000000000
DAY = 86400000


def ttft_samples(n, base_ms, start=NOW - 20 * DAY, step=60000):
    """n 个升序 TTFT 样本（时间从 start 起，间隔 step，互不重叠铺开）。"""
    return [{"at": start + i * step, "ttft_ms": base_ms} for i in range(n)]


def tps_samples(n, base_tps, start=NOW - 20 * DAY, step=60000):
    return [{"at": start + i * step, "tps": base_tps} for i in range(n)]


def mixed_samples(n, ttft, tps, start=NOW - 20 * DAY, step=60000, retry_every=0, inp=1000, cc=0, cr=0):
    out = []
    for i in range(n):
        out.append({"at": start + i * step, "ttft_ms": ttft, "tps": tps,
                    "retry_count": 1 if retry_every and (i % retry_every == 0) else 0,
                    "input_tokens": inp, "cache_creation": cc, "cache_read": cr})
    return out


def split(samples):
    return zusage._perf_diag_windows(samples)


class DiagPureTests(unittest.TestCase):
    """T24/T25：评测器边界与负向（不经 DB）。"""

    def test_sample_class_boundaries(self):
        cases = [(0, "none"), (9, "none"), (10, "p50"), (19, "p50"), (20, "conservative"),
                 (49, "conservative"), (50, "full"), (100, "full"), (500, "full")]
        for n, want in cases:
            self.assertEqual(zusage._perf_diag_class(n), want, "n=%d" % n)

    def test_windows_exclude_current_from_baseline(self):
        """T25「历史包含当前值应失败」：基准窗与当前窗按构造不重叠。"""
        samples = mixed_samples(45, 900, 100)
        cur, base, cw, bw = split(samples)
        self.assertEqual(len(cur), 20)
        self.assertLess(bw["to_ms"], cw["from_ms"], "基准窗上界 < 当前窗下界（不重叠）")
        self.assertTrue(all(s["at"] < cur[0]["at"] for s in base), "基准不含当前样本")

    def test_d01_boundaries_and_sustained(self):
        base = ttft_samples(50, 1000)
        # 两子窗都 > 1.5×1000+1000=2500：observed warning
        cur = ttft_samples(10, 3000, start=NOW - 10 * DAY)
        r = zusage._perf_diag_d01(cur, base, {}, cur[0], {"from_ms": None, "to_ms": None}, [], NOW)
        self.assertEqual((r["evidence_status"], r["severity"]), ("observed", "warning"))
        self.assertEqual(r["n"], 10)
        # 边界：恰等于阈值不算越阈（2500 不 > 2500）
        cur_eq = ttft_samples(10, 2500, start=NOW - 10 * DAY)
        r2 = zusage._perf_diag_d01(cur_eq, base, {}, cur_eq[0], {"from_ms": None, "to_ms": None}, [], NOW)
        self.assertEqual(r2["evidence_status"], "possible", "恰在阈值：不判持续变慢")
        # 单边越阈（短尖峰）→ possible（T25 短尖峰负向）
        half = ttft_samples(5, 3000, start=NOW - 10 * DAY) + ttft_samples(5, 1000, start=NOW - 10 * DAY + 5 * 60000)
        r3 = zusage._perf_diag_d01(half, base, {}, half[0], {"from_ms": None, "to_ms": None}, [], NOW)
        self.assertEqual(r3["evidence_status"], "possible")
        # 边界样本数：cur 9 / base 49 → insufficient
        r4 = zusage._perf_diag_d01(ttft_samples(9, 3000), ttft_samples(49, 1000), {}, {},
                                   {"from_ms": None, "to_ms": None}, [], NOW)
        self.assertEqual(r4["evidence_status"], "insufficient")
        r5 = zusage._perf_diag_d01(ttft_samples(10, 3000), ttft_samples(49, 1000), {}, {},
                                   {"from_ms": None, "to_ms": None}, [], NOW)
        self.assertEqual(r5["evidence_status"], "insufficient", "基准 49 <50：不足")
        r6 = zusage._perf_diag_d01(ttft_samples(10, 3000), ttft_samples(50, 1000), {}, {},
                                   {"from_ms": None, "to_ms": None}, [], NOW)
        self.assertEqual(r6["evidence_status"], "observed", "基准恰 50：够")

    def test_d02_threshold(self):
        base = tps_samples(30, 100)
        cur = tps_samples(10, 70, start=NOW - 10 * DAY)   # 70 < 75
        r = zusage._perf_diag_d02(cur, base, {}, cur[0], {"from_ms": None, "to_ms": None}, [], NOW)
        self.assertEqual((r["evidence_status"], r["severity"]), ("observed", "warning"))
        cur_border = tps_samples(10, 75, start=NOW - 10 * DAY)   # 75 不 < 75
        r2 = zusage._perf_diag_d02(cur_border, base, {}, cur_border[0], {"from_ms": None, "to_ms": None}, [], NOW)
        self.assertEqual(r2["evidence_status"], "possible")
        r3 = zusage._perf_diag_d02(tps_samples(9, 70), base, {}, {}, {"from_ms": None, "to_ms": None}, [], NOW)
        self.assertEqual(r3["evidence_status"], "insufficient")

    def test_d03_relative_and_absolute(self):
        cur = [{"name": "terminal", "dur_ms": 130000}]
        base = [{"name": "terminal", "dur_ms": 30000}] * 30   # P90=30000 → limit max(120s, 60s)=120s（P90 需 ≥30）
        r = zusage._perf_diag_d03(cur, base, {}, {}, [], NOW)
        self.assertEqual((r["evidence_status"], r["severity"]), ("observed", "warning"))
        self.assertEqual(r["threshold"]["base_p90_ms"], 30000)
        # 基准缺失：只描述长时（130s > 120s），不标相对异常 → severity info
        r2 = zusage._perf_diag_d03(cur, [], {}, {}, [], NOW)
        self.assertEqual((r2["evidence_status"], r2["severity"]), ("observed", "info"))
        self.assertIn("只描述长时", r2["reason"])
        # 基准 10 行（<30，P90 噪声大）：只按绝对阈 → info
        r2b = zusage._perf_diag_d03(cur, base[:10], {}, {}, [], NOW)
        self.assertEqual((r2b["evidence_status"], r2b["severity"]), ("observed", "info"), "基准 10<30：不标相对异常")
        # 同类多次超时（≥2 次 >120s）→ observed warning
        r3c = zusage._perf_diag_d03(cur + [{"name": "terminal", "dur_ms": 125000}], base, {}, {}, [], NOW)
        self.assertEqual((r3c["evidence_status"], r3c["severity"]), ("observed", "warning"))
        self.assertGreaterEqual(r3c["observed"]["timeouts"], 2)
        # 未超阈
        r3 = zusage._perf_diag_d03([{"name": "t", "dur_ms": 90000}], [], {}, {}, [], NOW)
        self.assertEqual(r3["evidence_status"], "possible")
        # 空窗口
        r4 = zusage._perf_diag_d03([], [], {}, {}, [], NOW)
        self.assertEqual(r4["evidence_status"], "insufficient")

    def test_d04_ratio_and_no_baseline(self):
        cur = mixed_samples(30, 900, 100, retry_every=6)     # 5/30 = 16.7%
        base = mixed_samples(30, 900, 100, retry_every=15)   # 2/30 = 6.7% → 2×=13.3%
        r = zusage._perf_diag_d04(cur, base, {}, {}, [], NOW)
        self.assertEqual((r["evidence_status"], r["severity"]), ("observed", "warning"))
        # 无基准（基线 <30）：只报比例
        r2 = zusage._perf_diag_d04(cur, [], {}, {}, [], NOW)
        self.assertEqual((r2["evidence_status"], r2["severity"]), ("observed", "info"))
        self.assertIn("只报告当前比例", r2["reason"])
        # 重试条数不足（4<5）→ insufficient
        cur3 = mixed_samples(30, 900, 100, retry_every=8)    # 30/8 → 3 条
        cur3[0]["retry_count"] = 1
        r3 = zusage._perf_diag_d04(cur3, base, {}, {}, [], NOW)
        self.assertEqual(r3["evidence_status"], "insufficient")
        # 比例未越阈（恰 10%）
        cur4 = mixed_samples(30, 900, 100, retry_every=6)
        for i in range(30):
            cur4[i]["retry_count"] = 1 if i < 3 else 0      # 3/30 = 10%，limit max(10%,13.3%)=13.3% → 不越
        cur5 = mixed_samples(50, 900, 100, retry_every=10)   # 5/50 = 10%（≥5 条且 ≥30 样本）
        r5 = zusage._perf_diag_d04(cur5, base, {}, {}, [], NOW)
        self.assertEqual(r5["evidence_status"], "possible", "10% < max(10%, 2×6.7%)：未越阈")

    def test_error_class_mapping_table(self):
        """复审点 7：_perf_diag_error_class 直测表——code 优先、message 兜底、四类＋cancelled
        ＋unknown 不猜。"""
        cases = [
            (("rate_limited", None, None), "rate_limited"),
            (("RATE_LIMIT_EXCEEDED", None, "whatever"), "rate_limited", ),
            ((None, "timeout", "connect to server failed"), "timeout", ),          # error_type 优先于 message
            ((None, None, "connection reset by peer"), "network"),
            ((None, None, "ECONNREFUSED"), "network"),
            ((None, None, "internal server error"), "server"),
            ((None, None, "bad gateway"), "server"),
            ((None, None, "502 upstream"), "server"),
            (("USER_CANCELLED", None, None), "cancelled"),
            ((None, None, "user cancelled the request"), "cancelled"),
            ((None, None, "something weird"), "unknown"),
            ((None, None, "5xx tokens produced"), "unknown"),                      # 纯数字上下文不猜类（"gene-rate-d" 这类子串消息本身要避开）
            ((None, None, "overloaded"), "server"),
        ]
        for (args, want) in cases:
            self.assertEqual(zusage._perf_diag_error_class(*args), want,
                             "args=%r → %s（期望 %s）" % (args, zusage._perf_diag_error_class(*args), want))

    def test_d05_cancelled_not_critical(self):
        """复审点 6 小缺口：cancelled×5 也不 critical（取消是用户终态）。"""
        rows = [{"cls": "cancelled", "at": NOW - i * 1000} for i in range(5)]
        r = zusage._perf_diag_d05(rows, {}, {}, [], NOW)
        self.assertEqual(r["severity"], "warning", "5 条取消：warning（非服务质量事件）")
        rows2 = rows + [{"cls": "server", "at": NOW}]
        r2 = zusage._perf_diag_d05(rows2, {}, {}, [], NOW)
        self.assertEqual(r2["severity"], "warning", "1 条硬错误：量级化（critical 需硬错误 ≥5 或限流在场）")
        rows3 = rows + [{"cls": "server", "at": NOW - i * 1000} for i in range(5)]
        r3 = zusage._perf_diag_d05(rows3, {}, {}, [], NOW)
        self.assertEqual(r3["severity"], "critical", "硬错误 ≥5：critical")

    def test_d05_unknown_not_guessed(self):
        rows = [{"cls": "rate_limited", "at": NOW - 1000}, {"cls": "unknown", "at": NOW - 2000}]
        r = zusage._perf_diag_d05(rows, {}, {}, [], NOW)
        self.assertEqual(r["evidence_status"], "observed")
        self.assertEqual(r["severity"], "critical", "已知类别（限流）→ critical")
        self.assertEqual(r["observed"]["by_class"], {"rate_limited": 1, "unknown": 1})
        self.assertNotIn("server", r["observed"]["by_class"], "未知错误不猜成 server 等类")
        r2 = zusage._perf_diag_d05([], {}, {}, [], NOW)
        self.assertEqual(r2["observed"]["errors"], 0)

    def test_d07_d09_type_level_only(self):
        cur = [{"name": "terminal", "dur_ms": 100, "at": NOW}] * 4
        r = zusage._perf_diag_d07(cur, len(cur), {}, {}, [], NOW)
        self.assertEqual((r["evidence_status"], r["severity"]), ("possible", "info"))
        self.assertIn("不能说命令重复", r["reason"], "无指纹：只报同类型")
        r2 = zusage._perf_diag_d07(cur[:3], 3, {}, {}, [], NOW)
        self.assertEqual(r2["evidence_status"], "possible", "3<4：未达阈值但给弱观测")
        # 5 分钟切窗由 op 负责（评测器只数输入子集）：给 5 分钟内的 4 条 → count=4
        spread = [{"name": "terminal", "dur_ms": 100, "at": NOW - i * 60000} for i in range(4)]
        r3 = zusage._perf_diag_d07(spread, 4, {}, {}, [], NOW)
        self.assertEqual(r3["observed"]["count"], 4)
        r4 = zusage._perf_diag_d07(spread[:1], 4, {}, {}, [], NOW)
        self.assertEqual(r4["observed"]["count"], 1, "op 切窗后只剩 1 条：不凑数")
        r4 = zusage._perf_diag_d09(cur[:3], {}, {}, [], NOW)
        self.assertEqual(r4["evidence_status"], "possible")
        r5 = zusage._perf_diag_d09(cur[:2], {}, {}, [], NOW)
        self.assertEqual(r5["evidence_status"], "insufficient")

    def test_d08_no_blocking_claim(self):
        spans = [{"turn_id": "t1", "dur_ms": 30000}, {"turn_id": "t2", "dur_ms": 90000}]
        r = zusage._perf_diag_d08(spans, {}, {}, [], NOW)
        self.assertEqual(r["evidence_status"], "possible")
        self.assertEqual(r["observed"]["turn"], "t2")
        self.assertFalse(r["threshold"]["blocking_claimed"], "join 依赖不可证：不判阻塞路径")
        r2 = zusage._perf_diag_d08([], {}, {}, [], NOW)
        self.assertEqual(r2["evidence_status"], "insufficient")

    def test_d10_bucket_boundary(self):
        rows = [{"input_tokens": 5000, "ttft_ms": 800} for _ in range(60)] + \
               [{"input_tokens": 25000, "ttft_ms": 1600} for _ in range(60)]
        r = zusage._perf_diag_d10(rows, {}, {}, [], NOW)
        self.assertEqual(r["evidence_status"], "possible")
        self.assertEqual(len(r["observed"]["buckets"]), 2)
        self.assertEqual(r["observed"]["buckets"][0]["bucket_in_10k"], 0)
        self.assertEqual(r["observed"]["buckets"][1]["bucket_in_10k"], 2)
        r2 = zusage._perf_diag_d10(rows[:99], {}, {}, [], NOW)
        self.assertEqual(r2["evidence_status"], "insufficient", "99<100：不足")
        r3 = zusage._perf_diag_d10([{"input_tokens": 5, "ttft_ms": 800}] * 100, {}, {}, [], NOW)
        self.assertEqual(r3["evidence_status"], "insufficient", "单桶：不足")

    def test_d11_pp_boundary(self):
        def mk(cr):
            return mixed_samples(50, 900, 100, cr=cr)
        cur = mk(6000)
        base_low = mk(1000)     # 命中比例 0%？cr>0 即算 cached：base 全 cr=1000 → 100%
        r = zusage._perf_diag_d11(cur, base_low, {}, {}, [], NOW)
        self.assertEqual(r["evidence_status"], "possible", "两窗都 100% cached：差 0pp，稳定")
        cur_mixed = mixed_samples(50, 900, 100, cr=1000)
        for i in range(25):
            cur_mixed[i]["cache_read"] = 0
        r2 = zusage._perf_diag_d11(cur_mixed, base_low, {}, {}, [], NOW)
        self.assertEqual(r2["evidence_status"], "observed")
        self.assertGreaterEqual(abs(r2["observed"]["cur_cached_ratio"] - r2["observed"]["base_cached_ratio"]) * 100, 20)
        # 差 10pp → possible
        cur_close = mixed_samples(50, 900, 100, cr=1000)
        for i in range(5):
            cur_close[i]["cache_read"] = 0       # 90% cached vs 100% → 10pp
        r3 = zusage._perf_diag_d11(cur_close, base_low, {}, {}, [], NOW)
        self.assertEqual(r3["evidence_status"], "possible")
        # 边界 49 → insufficient
        r4 = zusage._perf_diag_d11(cur_mixed[:49], base_low, {}, {}, [], NOW)
        self.assertEqual(r4["evidence_status"], "insufficient")

    def test_d13_lane_minimum(self):
        groups = {
            ("pa", "m", "first_token", "main", 0): {"vals": [100.0] * 50, "errors": 1, "cancelled": 2, "coverage": 0.9, "total": 55},
            ("pb", "m", "first_token", "main", 0): {"vals": [120.0] * 60, "errors": 0, "cancelled": 0, "coverage": 0.95, "total": 62},
        }
        r = zusage._perf_diag_d13(groups, {}, {}, [], NOW)
        self.assertEqual(r["evidence_status"], "possible")
        self.assertEqual(len(r["observed"]["lanes"]), 2)
        self.assertFalse(r["threshold"]["auto_switch"])
        r2 = zusage._perf_diag_d13({k: v for k, v in list(groups.items())[:1]}, {}, {}, [], NOW)
        self.assertEqual(r2["evidence_status"], "insufficient")

    def test_d06_d12_honest_insufficient(self):
        for rule in (zusage._perf_diag_insufficient("D06", {}, "需要实时活动上下文（heartbeat/事件流），内核静态库不可判定", [], "x"),
                     zusage._perf_diag_insufficient("D12", {}, "需要资源中心可信时间轴与工具时间同设备对齐；本仓未接入", [], "x")):
            self.assertEqual(rule["evidence_status"], "insufficient")
            self.assertIsNone(rule["observed"], "insufficient 不提示异常")


class DiagCliTests(unittest.TestCase):
    """CLI E2E（EnvCase 风格的最小子集：夹具库 + run_cli）。"""

    def setUp(self):
        import tempfile
        self.dir = Path(tempfile.mkdtemp(prefix="perf-diag-"))
        self.home = Path(tempfile.mkdtemp(prefix="perf-diag-home-"))
        self._saved = zusage.DB_PATH

    def tearDown(self):
        import shutil
        os.environ.pop("ZCODE_SESSION_DB_PATH", None)
        zusage.DB_PATH = self._saved
        shutil.rmtree(str(self.dir), ignore_errors=True)
        shutil.rmtree(str(self.home), ignore_errors=True)

    def run_cli(self, db, *args):
        env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP") if k in os.environ}
        env.update(ZCODE_SESSION_DB_PATH=str(db), HOME=str(self.home), USERPROFILE=str(self.home))
        import subprocess
        return subprocess.run([sys.executable, "-B", str(ROOT / "zusage.py"), *args],
                              capture_output=True, encoding="utf-8", env=env,
                              stdin=subprocess.DEVNULL, timeout=120)

    @staticmethod
    def _shift_to_now(db):
        """夹具时间整体平移到「现在」附近（*_at 列；排除 *_ms 时长列）——否则 357 天前的
        行全在 30 天窗外的 E2E 只能验形状（R1-P3：结构性假绿）。"""
        import sqlite3 as s3
        import time as _time
        con = s3.connect(str(db))
        now = int(_time.time() * 1000)
        mx = con.execute("select max(completed_at) from model_usage").fetchone()[0]
        delta = (now - 5 * 60 * 1000) - mx
        for t in ("model_usage", "turn_usage", "tool_usage", "session"):
            cols = [r[1] for r in con.execute("PRAGMA table_info(%s)" % t)]
            pick = [c for c in cols if c.endswith("_at") or (c.startswith("time_") and not c.endswith("_ms"))]
            if pick:
                con.execute("update %s set %s" % (t, ", ".join(c + " = " + c + " + %d" % delta for c in pick)))
        con.commit()
        con.close()

    def test_envelope_13_rules_and_insufficient_honesty(self):
        """T26：信封 13 个规则 id 齐全、形状统一；D06/D12 诚实 insufficient；时移后窗口有数据，
        规则吃到真实 n（非全 insufficient 的形状测试）。WDA-412 后 session a 有 first_token
        （6 样本）与 start（w3 无首字回退，1 样本）两个可比组：组级规则 D01/D02/D10/D11
        每组一条 → 2×4＋9 条全局规则 = 17 条实例。"""
        db = fx.build(self.dir / "full", "full")
        self._shift_to_now(db)
        body = json.dumps({"schema_version": 1, "scope": {"kind": "session", "session_id": fx.SID["a"]},
                           "tz_offset_min": 480})
        out = self.run_cli(db, "perf", "diagnostics", body)
        self.assertEqual(out.returncode, 0, out.stderr[-300:] or out.stdout[-300:])
        env = json.loads(out.stdout)
        self.assertEqual((env["op"], env["ok"]), ("diagnostics", True))
        rules = env["data"]["rules"]
        # 组级规则每组一条（样本多组在前）：D01/D02/D10/D11 ×（first_token＋start 两组）
        # ＋D03–D09/D12/D13 全局各一条；13 个规则 id 仍齐全有序
        self.assertEqual([r["rule_id"] for r in rules],
                         ["D01", "D01", "D02", "D02", "D03", "D04", "D05", "D06", "D07",
                          "D08", "D09", "D10", "D10", "D11", "D11", "D12", "D13"],
                         "13 规则 id 按序齐全，组级规则每组一条（WDA-412 后 session a 两组）")
        d01s = [r for r in rules if r["rule_id"] == "D01"]
        self.assertEqual([(r["scope"]["group"]["window_from"], r["n"], r["baseline_n"]) for r in d01s],
                         [("first_token", 3, 0), ("start", 0, 0)],
                         "D01 n 只数带首字样本：first_token 组 w1/w2/live1=3；start 组只有无首字的 w3 → 0")
        sg = next(r for r in d01s if r["scope"]["group"]["window_from"] == "start")
        self.assertEqual((sg["scope"]["group"]["provider_id"], sg["scope"]["group"]["model_id"],
                          sg["scope"]["group"]["source"], sg["scope"]["group"]["is_child"]),
                         (fx.PROVIDER, fx.FAST, "main", False), "start 组＝w3 所在可比组")
        self.assertEqual(sg["evidence_status"], "insufficient")
        for r in rules:
            for key in ("rule_id", "rule_version", "severity", "evidence_status", "scope", "window",
                        "baseline_window", "n", "baseline_n", "coverage", "observed", "threshold",
                        "excluded", "reason", "evidence_refs", "suggested_action", "as_of_ms"):
                self.assertIn(key, r, "%s 缺字段 %s" % (r["rule_id"], key))
            self.assertIn(r["evidence_status"], ("observed", "possible", "insufficient"))
        by_id = {r["rule_id"]: r for r in rules}
        self.assertEqual(by_id["D06"]["evidence_status"], "insufficient")
        self.assertEqual(by_id["D12"]["evidence_status"], "insufficient")
        self.assertIn("rule_version", by_id["D01"])
        self.assertEqual(by_id["D01"]["rule_version"], 2, "v2：审查修复批（错误分类接线/窗口重构）后升版")
        # 时移后窗口有真实数据：至少一条规则拿到非零 n（不是全 insufficient 的形状测试）
        self.assertTrue(any(r["evidence_status"] != "insufficient" for r in rules),
                        "时移后的夹具应有可评样本：" + json.dumps({r["rule_id"]: r["n"] for r in rules}))

    def test_t26_no_network_calls(self):
        """T26：诊断链路无 LLM/网络——审计钩子把 socket/urllib 变成硬错误。"""
        import subprocess
        audit_script = """
import sys, os, json, tempfile
from pathlib import Path
ROOT = Path(%(root)r)
sys.path.insert(0, str(ROOT))
blocked = []
def hook(event, args):
    # 只拦真实网络出口；gethostname 是本地机器指纹盐（非网络），放行
    if event in ("socket.connect", "socket.getaddrinfo", "socket.sendto", "socket.sendmail", "urllib.Request"):
        blocked.append((event, str(args)[:80]))
        raise RuntimeError("network blocked in diagnostics path: " + event)
sys.addaudithook(hook)
from tests.helpers.py_test_support import load_module
from tests.helpers import perf_fixture as fx
d = tempfile.mkdtemp()
db = fx.build(d, "full")
# 先指向夹具库与临时 HOME，再加载 zusage：DB_PATH 在模块导入时就解析定了，顺序反了会落到
# 真实 HOME 下的默认库（开发机上恰好存在，于是用例一直在读真实用量库；HOME 被重定向的干净环境必红）。
os.environ["ZCODE_SESSION_DB_PATH"] = str(db)
os.environ["HOME"] = d
os.environ["USERPROFILE"] = d
z = load_module("zd", ROOT / "zusage.py")
assert str(z.DB_PATH) == str(db), (str(z.DB_PATH), str(db))
ctx = z.default_context("zcode")
body = {"schema_version": 1, "scope": {"kind": "session", "session_id": fx.SID["a"]}, "tz_offset_min": 480}
result = z._perf_query("diagnostics", ctx, body)
rules = result["data"]["rules"]
print(json.dumps({"ok": result["ok"], "rules": len(rules), "blocked": blocked}))
""" % {"root": str(ROOT)}
        out = subprocess.run([sys.executable, "-c", audit_script], capture_output=True, encoding="utf-8", timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr[-400:])
        payload = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(payload["ok"], True)
        self.assertEqual(payload["rules"], 13)
        self.assertEqual(payload["blocked"], [], "诊断链路零网络调用（T26）")

    def test_two_sources_stay_separate(self):
        """T25 负向「不同 source 不串」：同模型同窗口的 main_turn 与 subagent 两组各自成组
        （D01/D02 的 scope.group.source 互异），legacy NULL source 行单独成组不混入 main。"""
        import sqlite3 as s3
        import time as _time
        db = self.dir / "src" / "db.sqlite"
        self.dir.joinpath("src").mkdir(parents=True, exist_ok=True)
        con = s3.connect(str(db))
        con.executescript(fx.SCHEMA)
        now = int(_time.time() * 1000)
        con.execute("insert into session (id, project_id, slug, directory, title, title_source,"
                    " version, time_created, time_updated) values (?,?,?,?,?, 'default', ?, ?, ?)",
                    ("sess_diag", "proj_d", "slug-d", "/tmp/d", "t-d", "4.2.0", now, now))
        rows = []
        for i in range(12):   # main_turn ×12（可评）
            st = now - (14 * DAY) + i * 60000
            rows.append(("m%02d" % i, "lr%02d" % i, "sess_diag", "td", "main_turn",
                         "pa", "ModelA", "completed", st, st + 200, st + 5000, 1000))
        for i in range(12):   # subagent ×12（可评，同模型）
            st = now - (14 * DAY) + i * 60000
            rows.append(("s%02d" % i, "ls%02d" % i, "sess_diag", "td", "subagent",
                         "pa", "ModelA", "completed", st, st + 200, st + 5000, 1000))
        # 注：现宿主 schema 的 query_source 是 NOT NULL——NULL source 只存在于 legacy 变体
        # （列被降级），那里 _perf_source_bucket(None) → "unknown" 自成一组，结构性不混入 main/sub
        con.executemany("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                        " query_source, provider_id, model_id, status, started_at, first_token_at,"
                        " completed_at, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?)", rows)
        con.commit()
        con.close()
        saved = zusage.DB_PATH
        zusage.DB_PATH = db
        os.environ["ZCODE_SESSION_DB_PATH"] = str(db)
        self.addCleanup(setattr, zusage, "DB_PATH", saved)
        env = zusage._perf_query("diagnostics", zusage.default_context("zcode"), {
            "schema_version": 1, "scope": {"kind": "session", "session_id": "sess_diag"}, "tz_offset_min": 480})
        d01s = [r for r in env["data"]["rules"] if r["rule_id"] == "D01"]
        srcs = sorted(r["scope"]["group"]["source"] for r in d01s if r["scope"].get("group"))
        self.assertIn("main", srcs, "main 组在")
        self.assertIn("sub", srcs, "sub 组在（不与 main 串）")
        for r in d01s:
            self.assertEqual(r["scope"]["group"]["model_id"], "ModelA")

    def test_op_level_positive_paths(self):
        """复审点 6：op 级正例——D01 持续变慢、D04 只报比例、D05 error_code 分类、D07 5 分钟
        切窗、D11 cache 比例变化，全部经真实 DB→op 链路（非纯函数自证）。"""
        import sqlite3 as s3
        import time as _time
        db = self.dir / "pos" / "db.sqlite"
        self.dir.joinpath("pos").mkdir(parents=True, exist_ok=True)
        con = s3.connect(str(db))
        con.executescript(fx.SCHEMA)
        now = int(_time.time() * 1000)
        con.execute("insert into session (id, project_id, slug, directory, title, title_source,"
                    " version, time_created, time_updated) values (?,?,?,?,?, 'default', ?, ?, ?)",
                    ("sess_pos", "proj_p", "slug-p", "/tmp/p", "t-p", "4.2.0", now, now))
        rows = []
        # 基准 50 行（9 天前一小时内的 50 行：落在 D11 基准窗 [cur_start-7d, cur_start)），
        # TTFT 1000 / TPS 200 / 输入 15000 / cr=1000
        for i in range(50):
            st = now - int(8.5 * DAY) + i * 60000   # 落在基准窗 [cur_start-7d, cur_start) 内
            rows.append(("b%02d" % i, "lb%02d" % i, "sess_pos", "tp", "main_turn",
                         "pa", "ModelA", "completed", st, st + 1000, st + 5000, 2000,
                         1000, 0, 1000))
        # 当前 50 行（2 天前起每 2 分钟一行：D11 当前窗 50），TTFT 3000 / TPS 100 / 输入 500 / cr=0
        # → D01 两子窗越阈、D11 100pp 反转、D10 两输入桶（15000 vs 500）
        for i in range(50):
            st = now - (2 * DAY) + i * 120000
            rows.append(("c%02d" % i, "lc%02d" % i, "sess_pos", "tp", "main_turn",
                         "pa", "ModelA", "completed", st, st + 3000, st + 20000, 500,
                         3000, 0, 0))
        # 第二线路 50 行（同模型同方法）：让 D13 凑成「同模型两线路」配对
        for i in range(50):
            st = now - int(8.5 * DAY) + i * 60000
            rows.append(("p%02d" % i, "lp%02d" % i, "sess_pos", "tp", "main_turn",
                         "pb", "ModelA", "completed", st, st + 1000, st + 5000, 2000,
                         1000, 0, 1000))
        # 重试样本：当前窗 6 行 retry_count=1（D04 只报比例：基线窗无重试计数）
        con.executemany("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                        " query_source, provider_id, model_id, status, started_at, first_token_at,"
                        " completed_at, output_tokens, time_to_first_token_ms, cache_creation_input_tokens,"
                        " cache_read_input_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
        con.execute("update model_usage set retry_count = 1 where id in ('c00','c02','c04','c06','c08','c10')")
        # 错误 6 条（error_code=rate_limited）→ D05 critical + 分类
        for i in range(6):
            st = now - 3 * DAY + i * 60000
            con.execute("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                        " query_source, provider_id, model_id, status, started_at, completed_at,"
                        " error_code) values (?,?,?,?,?,?,?,?,?,?,?)",
                        ("e%02d" % i, "le%02d" % i, "sess_pos", "tp", "main_turn",
                         "pa", "ModelA", "error", st, st + 1000, "rate_limited"))
        # 工具：最近 5 分钟同类型 4 次（D07 op 级切窗）＋ 1 次 200s 慢工具（D03）
        for i in range(4):
            st = now - 4 * 60000 + i * 30000
            con.execute("insert into tool_usage (tool_call_id, session_id, turn_id, tool_name,"
                        " status, started_at, completed_at) values (?,?,?,?,?,?,?)",
                        ("tl%d" % i, "sess_pos", "tp", "Bash", "completed", st, st + 5000))
        # 一次 200s 慢工具（desc 扫描必须看到「最新端」的长尾——R1-P2 的回归点）
        con.execute("insert into tool_usage (tool_call_id, session_id, turn_id, tool_name,"
                    " status, started_at, completed_at) values (?,?,?,?,?,?,?)",
                    ("tlslow", "sess_pos", "tp", "Bash", "completed", now - 10 * 60000, now - 10 * 60000 + 200000))
        con.commit()
        con.close()
        saved = zusage.DB_PATH
        zusage.DB_PATH = db
        os.environ["ZCODE_SESSION_DB_PATH"] = str(db)
        self.addCleanup(setattr, zusage, "DB_PATH", saved)
        env = zusage._perf_query("diagnostics", zusage.default_context("zcode"), {
            "schema_version": 1, "scope": {"kind": "session", "session_id": "sess_pos"}, "tz_offset_min": 480})
        by_id = {r["rule_id"]: r for r in env["data"]["rules"]}
        # 逐分组发射：断言选 pa 组（pb 是对照组）
        d01 = [r for r in env["data"]["rules"] if r["rule_id"] == "D01" and r["scope"].get("group", {}).get("provider_id") == "pa"][0]
        self.assertEqual((d01["evidence_status"], d01["severity"]), ("observed", "warning"),
                         "D01：20 当前/50 基准、两子窗都 3000>2500 → " + json.dumps(
                             {k: d01[k] for k in ("evidence_status", "reason", "n", "baseline_n", "coverage")},
                             ensure_ascii=False))
        self.assertEqual(d01["scope"]["group"]["window_from"], "first_token", "分组键含计时方法（复审点 3）")
        d04 = [r for r in env["data"]["rules"] if r["rule_id"] == "D04"][0]
        self.assertEqual(d04["evidence_status"], "observed", "D04 触发（6/60 重试）→ " + json.dumps(
            {k: d04[k] for k in ("evidence_status", "reason", "n", "baseline_n")}, ensure_ascii=False))
        self.assertIn("重试比例 10%", d04["reason"], "D04 触发（比例越阈即报；基准比例 0 时按 10% 下限）")
        d11 = [r for r in env["data"]["rules"] if r["rule_id"] == "D11" and r["scope"].get("group", {}).get("provider_id") == "pa"][0]
        self.assertEqual((d11["evidence_status"], d11["severity"]), ("observed", "warning"),
                         "D11：cache 命中 0%↔100% 反转（复审 P1 复测）")
        d05 = by_id["D05"]
        self.assertEqual(d05["severity"], "critical", "限流在场 → critical")
        self.assertEqual(d05["observed"]["by_class"].get("rate_limited"), 6, "error_code 分类 e2e")
        d07 = by_id["D07"]
        self.assertEqual(d07["observed"]["count"], 4, "D07：5 分钟窗锚 as_of（G11）——4 次快速在窗；6.7 分钟前的慢工具不算「刚刚」")
        # 复审遗留 3：D13 lane 的 errors/cancelled 必须非零（4 元组查 5 元组键的死代码曾让它们恒 0）
        d13 = by_id["D13"]
        lane_main = [l for l in d13["observed"]["lanes"] if l["provider"] == "pa" and l["source"] == "main"]
        self.assertTrue(lane_main, "D13 表含 main lane")
        self.assertGreaterEqual(lane_main[0]["errors"], 6, "lane errors 与错误行数对账（不恒 0）")
        for l in d13["observed"]["lanes"]:
            self.assertLessEqual(l["coverage"], 1.0, "lane coverage ≤1（终审 P1：借样凑数防复发断言）")
        d03 = by_id["D03"]
        self.assertEqual(d03["evidence_status"], "observed", "D03：200s 慢工具被 desc 扫描看到")
        self.assertEqual((d03["severity"], d03["observed"]["dur_ms"] >= 200000), ("info", True),
                         "同工具基准 <30：只描述长时不标相对异常")

    def test_g11_scope_isolation_project(self):
        """G11：project 作用域不再扩 all——别的项目的样本/工具/轮不进诊断证据；
        scope_effective 如实报 project，规则引用也带 project。"""
        import sqlite3 as s3
        import time as _time
        db = self.dir / "g11" / "db.sqlite"
        self.dir.joinpath("g11").mkdir(parents=True, exist_ok=True)
        con = s3.connect(str(db))
        con.executescript(fx.SCHEMA)
        now = int(_time.time() * 1000)
        for sid, proj in (("sess_a", "proj_a"), ("sess_b", "proj_b")):
            con.execute("insert into session (id, project_id, slug, directory, title, title_source,"
                        " version, time_created, time_updated) values (?,?,?,?,?, 'default', ?, ?, ?)",
                        (sid, proj, "slug-" + proj, "/tmp/" + proj, "t-" + proj, "4.2.0", now, now))
        rows = []
        for i in range(40):   # proj_a：40 个慢样本（pa/ModelA，2 天前）
            st = now - (2 * DAY) + i * 120000
            rows.append(("a%02d" % i, "la%02d" % i, "sess_a", "ta", "main_turn",
                         "pa", "ModelA", "completed", st, st + 3000, st + 20000, 500,
                         3000, 0, 0))
        for i in range(40):   # proj_b：对照（pb/ModelB）
            st = now - (2 * DAY) + i * 120000
            rows.append(("b%02d" % i, "lb%02d" % i, "sess_b", "tb", "main_turn",
                         "pb", "ModelB", "completed", st, st + 1000, st + 5000, 2000,
                         1000, 0, 0))
        con.executemany("insert into model_usage (id, logical_request_id, session_id, turn_id,"
                        " query_source, provider_id, model_id, status, started_at, first_token_at,"
                        " completed_at, output_tokens, time_to_first_token_ms, cache_creation_input_tokens,"
                        " cache_read_input_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
        # 工具与轮：两项目各一条（sess_a 的轮显著更慢，便于辨认证据来源）
        con.execute("insert into tool_usage (tool_call_id, session_id, turn_id, tool_name,"
                    " status, started_at, completed_at) values (?,?,?,?,?,?,?)",
                    ("ta1", "sess_a", "ta", "Bash", "completed", now - 600000, now - 60000))
        con.execute("insert into tool_usage (tool_call_id, session_id, turn_id, tool_name,"
                    " status, started_at, completed_at) values (?,?,?,?,?,?,?)",
                    ("tb1", "sess_b", "tb", "Bash", "completed", now - 600000, now - 60000))
        con.execute("insert into turn_usage (turn_id, session_id, status, started_at, completed_at)"
                    " values ('ta', 'sess_a', 'completed', ?, ?)", (now - 3600000, now - 600000))
        con.execute("insert into turn_usage (turn_id, session_id, status, started_at, completed_at)"
                    " values ('tb', 'sess_b', 'completed', ?, ?)", (now - 3600000, now - 1200000))
        con.commit()
        con.close()
        saved = zusage.DB_PATH
        zusage.DB_PATH = db
        os.environ["ZCODE_SESSION_DB_PATH"] = str(db)
        self.addCleanup(setattr, zusage, "DB_PATH", saved)
        env = zusage._perf_query("diagnostics", zusage.default_context("zcode"), {
            "schema_version": 1, "scope": {"kind": "project", "project_id": "proj_a"}, "tz_offset_min": 480})
        self.assertEqual(env["data"]["scope_effective"], "project", "G11：project 如实报 project（不扩 all）")
        groups = set()
        for r in env["data"]["rules"]:
            self.assertEqual(r["scope"]["kind"], "project", "规则引用的作用域＝project")
            g = r["scope"].get("group")
            if g:
                groups.add((g["provider_id"], g["model_id"]))
        self.assertIn(("pa", "ModelA"), groups, "proj_a 的分组在场")
        self.assertNotIn(("pb", "ModelB"), groups, "proj_b 的样本不进 proj_a 的诊断")
        d08 = [r for r in env["data"]["rules"] if r["rule_id"] == "D08"][0]
        if d08["evidence_status"] != "insufficient":
            self.assertEqual(d08["observed"]["turn"], "ta", "轮跨度只来自 proj_a 的会话")
        cov = env["coverage"]
        self.assertGreater(cov["total"], 0)
        self.assertEqual(cov["truncated"], False)

    def test_caps_lists_diagnostics(self):
        db = fx.build(self.dir / "full", "full")
        out = self.run_cli(db, "perf", "caps")
        self.assertEqual(out.returncode, 0, out.stderr[-200:])
        caps = json.loads(out.stdout)
        self.assertIn("diagnostics", caps["ops"])


if __name__ == "__main__":
    unittest.main()
