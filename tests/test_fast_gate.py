# -*- coding: utf-8 -*-
"""Fast Gate（AQE 2.0 spec 03）的行为契约：影子缺省、启用门（cohort 配置+影子证据+熔断器）、
scoped 签发（SCOPED_GATE_PASS 绝不冒充全量）、影子对照行。

不变量：
- 没有仓库政策文件 scripts/fast_gate_cohorts.json ＝ shadow：gate 一律完整检查（FAST-01）。
- scoped 只能签在「可信 anchor 基线 + cohort 在册 + 影子证据达标 + 无熔断」的候选上；
  缺任何一件退回完整检查（FAST-02/03，fail-closed）。
- SCOPED_GATE_PASS 不是 FULL_PASS：不进复用库、不产 anchor、merge_evidence 恒 False。
- 影子对照行如实区分「scoped 本会覆盖」与「全量真抓到」，定位不了就记 can_localize=false（FAST-04）。
- 熔断器状态文件在（哪怕内容损坏）＝scoped 停签（FAST-05）。
- 删掉政策文件即回到完整检查（FAST-07 回滚）。
"""
import contextlib
import hashlib
import io
import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import test_check_all as base  # noqa: E402  复用它的进程替身、假锁与 main() 夹具

check_all = base.check_all

PROOF = {"schema": check_all.FAST_GATE_PROOF_SCHEMA, "candidates": 30, "low_risk": 20,
         "adversarial": 10, "false_passes": 0, "generated_at": time.time(),
         "thresholds_met": True, "out_of_budget": False, "base_locatable": True, "preflight_risk": []}


def _write_proof(directory, proof=None):
    proof = dict(PROOF if proof is None else proof)
    path = Path(directory) / "fast-gate-proof.json"
    raw = json.dumps(proof, ensure_ascii=False, sort_keys=True).encode("utf-8")
    path.write_bytes(raw)
    return "fast-gate-proof.json", hashlib.sha256(raw).hexdigest()   # 政策钉仓库相对路径（审查员 A MINOR）


def _cfg(directory, mode="enabled", cohorts=None, proof=None):
    proof_rel, proof_sha = _write_proof(directory, proof)
    return {"schema": check_all.FAST_GATE_COHORT_SCHEMA, "mode": mode,
            "cohorts": cohorts if cohorts is not None else [{"dependency_groups": ["fam_pet"], "max_risk": "L2"}],
            "proof_path": proof_rel, "proof_sha256": proof_sha}


def _plan(**over):
    """替身计划：可信 anchor 基线、fam_pet、L1、闭包完整（scoped 可签的理想形状）。"""
    plan = {
        "schema_version": 1, "decision": "CHANGED", "fallback_reason": None,
        "base_ref": "refs/remotes/fork/main", "base_sha": "b" * 40, "merge_base": "b" * 40, "head_sha": "c" * 40,
        "changed_files": [{"path": "src/pet/00-pet.cjs", "statuses": ["M"]}],
        "matched_rules": ["fam_pet"], "dependency_groups": ["fam_pet"], "required_quick_ids": ["sync_plugin"],
        "discovered_node_files": ["tests/a.test.cjs", "tests/b.test.cjs", "tests/c.test.cjs"],
        "discovered_python_files": ["tests/test_x.py", "tests/test_y.py"],
        "selected_node_files": ["tests/a.test.cjs"], "selected_python_files": ["tests/test_x.py"],
        "selection_skipped_node": 2, "selection_skipped_python": 1, "explain": [], "risk_level": "L1",
        "dev": {"complete": True, "threshold_exceeded": False, "blockers": [],
                "selected_node_files": ["tests/a.test.cjs"], "selected_python_files": ["tests/test_x.py"],
                "required_quick_ids": ["sync_plugin"], "dependency_groups": ["fam_pet"]},
        "base_source": "trusted_anchor", "anchor_run_id": "anchor-run-1",
    }
    plan.update(over)
    return plan


class FastGateEnablementTests(unittest.TestCase):
    """_fast_gate_enablement 的判定矩阵（单元级：政策/证据/熔断全部打桩）。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        # 账本完整性与目标分支祖先状态缺省钉成通过：单测不得受宿主机共享账本或远端 fork/main 推进影响
        for name in ("_ledger_integrity_ok", "_target_ref_is_head_ancestor"):
            patcher = mock.patch.object(check_all, name, return_value=True)
            patcher.start()
            self.addCleanup(patcher.stop)

    def _enable(self, plan=None, cfg="USE_DEFAULT", proof_ok=(True, []), breaker=None, cohorts=None,
                ledger_ok=True):
        plan = plan if plan is not None else _plan()
        if cfg == "USE_DEFAULT":
            cfg = _cfg(self.tmp.name, cohorts=cohorts)
        patches = [
            mock.patch.object(check_all, "_fast_gate_config", return_value=cfg),
            mock.patch.object(check_all, "_fast_gate_proof_ok", return_value=proof_ok),
            mock.patch.object(check_all, "_fast_gate_breaker_active", return_value=breaker),
            mock.patch.object(check_all, "_ledger_integrity_ok", return_value=ledger_ok),
        ]
        for patcher in patches:
            patcher.start()
            self.addCleanup(patcher.stop)
        return check_all._fast_gate_enablement(plan)

    def test_no_config_keeps_shadow_mode_and_gate_full(self):
        with mock.patch.object(check_all, "_fast_gate_config", return_value=None):
            out = check_all._fast_gate_enablement(_plan())
        self.assertFalse(out["scoped_allowed"])
        self.assertFalse(out["enabled"])
        self.assertEqual(out["mode"], "shadow")
        self.assertTrue(out["eligible"], "资格判定独立于启用：eligible 只看闭包与风险")

    def test_shadow_mode_config_never_signs_scoped(self):
        out = self._enable(cfg=_cfg(self.tmp.name, mode="shadow"))
        self.assertFalse(out["scoped_allowed"])
        self.assertIn("cohort_mode_shadow", out["reasons"])

    def test_full_enablement_signs_scoped_allowed_with_cohort(self):
        out = self._enable()
        self.assertTrue(out["scoped_allowed"])
        self.assertTrue(out["enabled"])
        self.assertEqual(out["cohort"], {"dependency_groups": ["fam_pet"], "max_risk": "L2"})
        self.assertNotIn("fast_gate_disabled:shadow", out["reasons"], "启用后缺省 shadow 原因消失")

    def test_no_valid_anchor_blocks_scoped_even_when_enabled(self):
        out = self._enable(plan=_plan(base_source=None, anchor_run_id=None))
        self.assertFalse(out["scoped_allowed"])
        self.assertIn("no_valid_anchor", out["reasons"])

    def test_plan_blockers_still_block_when_enabled(self):
        plan = _plan(dev={"complete": False, "threshold_exceeded": False,
                          "blockers": [{"path": "inject-main.cjs", "rule": "FULL_FALLBACK",
                                        "reason": "high_risk_path:inject-main.cjs"}],
                          "selected_node_files": [], "selected_python_files": [],
                          "required_quick_ids": [], "dependency_groups": ["fam_pet"]},
                     risk_level="L3", decision="FULL_FALLBACK")
        out = self._enable(plan=plan)
        self.assertFalse(out["scoped_allowed"], "L3/闭包不完整：启用也不签（FAST-02）")
        self.assertIn("plan_not_eligible", out["reasons"])

    def test_cohort_mismatch_and_risk_cap_block_scoped(self):
        out = self._enable(plan=_plan(dependency_groups=["fam_quota"],
                                      dev=dict(_plan()["dev"], dependency_groups=["fam_quota"])))
        self.assertFalse(out["scoped_allowed"])
        self.assertIn("cohort_mismatch", out["reasons"])
        out2 = self._enable(cohorts=[{"dependency_groups": ["fam_pet"], "max_risk": "L0"}])
        self.assertFalse(out2["scoped_allowed"])
        self.assertTrue(any(r.startswith("cohort_risk_cap:") for r in out2["reasons"]))

    def test_proof_shortfalls_block_scoped(self):
        cases = [((False, ["proof_candidates:5"]), "proof_candidates:5"),
                 ((False, ["proof_false_passes:2"]), "proof_false_passes:2")]
        for proof_ok, expect in cases:
            with self.subTest(expect=expect):
                out = self._enable(proof_ok=proof_ok)
                self.assertFalse(out["scoped_allowed"])
                self.assertIn(expect, out["reasons"])

    def test_breaker_blocks_scoped_and_corrupt_state_is_conservative(self):
        out = self._enable(breaker={"reason": "scoped_missed_regression", "at": time.time()})
        self.assertFalse(out["scoped_allowed"])
        self.assertTrue(any(r.startswith("circuit_breaker:") for r in out["reasons"]))
        out2 = self._enable(breaker={"reason": "corrupt_breaker_state"})
        self.assertFalse(out2["scoped_allowed"], "损坏的熔断状态也按「在」处理")

    def test_corrupt_ledger_blocks_scoped_fail_closed(self):
        # spec ANCHOR-06：累计账本损坏＝scoped 的累计闭包没了计数依据，fail-closed 退回完整检查
        out = self._enable(ledger_ok=False)
        self.assertFalse(out["scoped_allowed"])
        self.assertIn("ledger_corrupt", out["reasons"])
        self.assertTrue(out["enabled"], "只是账本坏了：启用态不变，退回的是完整检查而非 shadow")

    def test_corrupt_breaker_file_blocks_via_real_reader(self):
        # 变异审查 2026-12-08 MAJOR-2：损坏分支必须走真函数验证——mock 替身让真函数体从未执行。
        # 实证比审查判定更深一层：损坏 JSON 原本真的返回 None（熔断被无视）＝产品缺陷，已修
        breaker = Path(self.tmp.name) / "breaker.json"
        with mock.patch.object(check_all._runtime, "fast_gate_breaker_path", return_value=breaker), \
             mock.patch.object(check_all, "_fast_gate_config", return_value=_cfg(self.tmp.name)), \
             mock.patch.object(check_all, "_fast_gate_proof_ok", return_value=(True, [])):
            breaker.write_text("{broken", encoding="utf-8")
            self.assertIsNotNone(check_all._fast_gate_breaker_active(), "JSON 损坏按「在」处理")
            breaker.write_text("[]", encoding="utf-8")
            self.assertIsNotNone(check_all._fast_gate_breaker_active(), "JSON 合法但非 dict 同样按「在」处理")
            out = check_all._fast_gate_enablement(_plan())
        self.assertFalse(out["scoped_allowed"], "损坏熔断状态＝scoped 停签")
        self.assertTrue(any(r.startswith("circuit_breaker:") for r in out["reasons"]))

    def test_missing_breaker_file_means_no_breaker(self):
        # 保守语义的边界：只有「文件不存在」才是无熔断正常态（其余在但坏/读不了都按「在」）
        with mock.patch.object(check_all._runtime, "fast_gate_breaker_path",
                               return_value=Path(self.tmp.name) / "absent.json"):
            self.assertIsNone(check_all._fast_gate_breaker_active(), "文件不存在＝无熔断")


class FastGateProofTests(unittest.TestCase):
    """_fast_gate_proof_ok 对真实文件的核验：登记摘要、阈值、时限、仓库相对路径。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        # proof_path 只认仓库相对路径（审查员 A MINOR）：把 ROOT 桩到临时目录，证据文件放「仓库内」
        patcher = mock.patch.object(check_all, "ROOT", Path(self.tmp.name))
        patcher.start()
        self.addCleanup(patcher.stop)

    def _cfg_with(self, proof=None, digest=None, proof_path=None):
        rel, sha = _write_proof(self.tmp.name, proof)
        return {"schema": check_all.FAST_GATE_COHORT_SCHEMA, "mode": "enabled", "cohorts": [],
                "proof_path": proof_path or rel, "proof_sha256": digest or sha}

    def test_honest_proof_passes(self):
        ok, reasons = check_all._fast_gate_proof_ok(self._cfg_with())
        self.assertTrue(ok, reasons)
        self.assertEqual(reasons, [])

    def test_tampered_proof_fails_digest(self):
        cfg = self._cfg_with()
        (Path(self.tmp.name) / "fast-gate-proof.json").write_text('{"schema": "...", "candidates": 999}',
                                                                  encoding="utf-8")
        ok, reasons = check_all._fast_gate_proof_ok(cfg)
        self.assertFalse(ok)
        self.assertIn("proof_digest_mismatch", reasons)

    def test_unregistered_or_unreadable_proof_fails(self):
        ok, reasons = check_all._fast_gate_proof_ok({"schema": "x", "mode": "enabled", "cohorts": []})
        self.assertFalse(ok)
        self.assertIn("proof_registration_incomplete", reasons)
        ok2, reasons2 = check_all._fast_gate_proof_ok(self._cfg_with(proof_path="missing-proof.json"))
        self.assertFalse(ok2)
        self.assertIn("proof_file_unreadable", reasons2)

    def test_absolute_or_escaping_proof_path_is_rejected(self):
        # 审查员 A MINOR + WDA-143：政策把证据指到仓库外＝没有可审计的锚；覆盖 Python 3.13 Windows 上
        # ntpath.isabs("/tmp/...") 返回 False 的无盘符根路径、Windows 盘符相对路径与 UNC 路径。
        for bad in ("/tmp/evil-proof.json", "\\evil-proof.json", "\\\\server\\share\\evil.json",
                    "C:\\evil-proof.json", "C:evil-proof.json", "../../evil-proof.json"):
            with self.subTest(proof_path=bad):
                ok, reasons = check_all._fast_gate_proof_ok(self._cfg_with(proof_path=bad))
                self.assertFalse(ok)
                self.assertIn("proof_path_outside_repo", reasons)
        # 模拟 Python 3.13 Windows（os.path.isabs("/tmp/...") == False）：守卫不得依赖 os.path.isabs
        with mock.patch.object(check_all.os.path, "isabs", return_value=False):
            ok_py313, reasons_py313 = check_all._fast_gate_proof_ok(self._cfg_with(proof_path="/tmp/evil-proof.json"))
        self.assertFalse(ok_py313)
        self.assertIn("proof_path_outside_repo", reasons_py313)

    def test_thresholds_and_freshness_are_enforced(self):
        stale = dict(PROOF, generated_at=time.time() - check_all.FAST_GATE_PROOF_MAX_AGE_S - 3600)
        ok, reasons = check_all._fast_gate_proof_ok(self._cfg_with(proof=stale))
        self.assertFalse(ok)
        self.assertIn("proof_stale_or_bad_time", reasons)
        thin = dict(PROOF, candidates=29, adversarial=9, low_risk=19, false_passes=1)
        ok2, reasons2 = check_all._fast_gate_proof_ok(self._cfg_with(proof=thin))
        self.assertFalse(ok2)
        for fragment in ("proof_candidates:29", "proof_low_risk:19", "proof_adversarial:9", "proof_false_passes:1"):
            self.assertTrue(any(r.startswith(fragment.split(":")[0]) for r in reasons2), reasons2)


class FastGateShadowRowTests(unittest.TestCase):
    def test_row_separates_scoped_coverage_from_full_findings(self):
        plan = _plan()
        report = {"run_id": "r1", "head_sha": "c" * 40, "base_sha": "b" * 40, "verdict": "FAILED",
                  "risk_level": "L1", "selection": {"base_source": "trusted_anchor", "anchor_run_id": "anchor-run-1"},
                  "suites": [{"ok": False, "failed_files": [{"file": "tests/a.test.cjs", "failures": 1},
                                                            {"file": "tests/UNRELATED.test.cjs", "failures": 1}]},
                             {"ok": True, "failed_files": []}]}
        row = check_all._fast_gate_shadow_row(plan, report)
        self.assertEqual(row["kind"], "gate-shadow")
        self.assertEqual(row["failed_files"], ["tests/UNRELATED.test.cjs", "tests/a.test.cjs"])
        self.assertEqual(row["scoped_missed"], ["tests/UNRELATED.test.cjs"],
                         "scoped 选集外的失败＝scoped 会放行的漏测样本")
        self.assertTrue(row["can_localize"])
        self.assertEqual((row["anchor_run_id"], row["base_source"]), ("anchor-run-1", "trusted_anchor"))

    def test_unlocalizable_failures_are_recorded_honestly(self):
        report = {"run_id": "r2", "verdict": "FAILED", "suites": [{"ok": False, "failed_files": None}]}
        row = check_all._fast_gate_shadow_row(_plan(), report)
        self.assertFalse(row["can_localize"], "定位不了就不定位：不猜")
        self.assertEqual(row["scoped_missed"], [])


class ScopedGateRunTests(base._MainFixture, base._HandlerLeakGuard, unittest.TestCase):
    """--gate 在启用条件全过时签 SCOPED_GATE_PASS 的端到端行为。"""

    def setUp(self):
        super().setUp()
        for obj, attr, val in (
            (check_all._runtime, "fast_gate_shadow_path", Path(self._scratch.name) / "shadow.jsonl"),
            (check_all, "_target_ref_is_head_ancestor", True),
        ):
            patcher = mock.patch.object(obj, attr, return_value=val)
            patcher.start()
            self.addCleanup(patcher.stop)

    _run = base.CheckAllMainTests._run

    def test_enabled_gate_signs_scoped_and_stores_neither_reuse_nor_anchor(self):
        cfg = _cfg(self._scratch.name)
        self._patch("_plan", return_value=_plan())
        self._patch("_fast_gate_config", return_value=cfg)
        self._patch("_fast_gate_proof_ok", return_value=(True, []))   # proof 核验另有专属单测：E2E 只测启用流
        target = Path(self._scratch.name) / "scoped.json"
        code, out, calls, started, _ = self._run(["--gate", "--base", "fork/main", "--report-json", str(target)],
                                                 test_outputs=dict(base.GREEN))
        self.assertEqual(code, 0, out)
        self.assertEqual(sorted(started), ["node-test", "python-test"])
        self.assertIn("SCOPED GATE PASS", out)
        self.assertNotIn("FULL PASS", out)
        self.assertNotIn("GATE PASS（经完整检查", out)
        node_cmd = next(c for c in calls if "--test" in c)
        self.assertEqual(node_cmd[-1], "tests/a.test.cjs", "scoped 只跑 cohort 选集，不起全量")
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["gate"]["via"]), ("SCOPED_GATE_PASS", "scoped"))
        self.assertTrue(report["gate"]["fast_gate"]["scoped_allowed"])
        self.assertFalse(report["merge_evidence"], "任何 gate 结论都不是合并证据")
        self.assertFalse(self.results_dir.exists(), "SCOPED_GATE_PASS 绝不进全量复用库")
        self.assertFalse(self.anchor_path.exists(), "局部门禁 PASS 不能递归生成新全量 anchor")
        rows = [json.loads(line) for line in self.ledger_path.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([r["kind"] for r in rows], ["gate-scoped"], "scoped 终局入账本（计累计预算）")
        self.assertEqual(rows[0]["anchor_run_id"], "anchor-run-1")

    def test_breaker_switches_gate_back_to_full(self):
        cfg = _cfg(self._scratch.name)
        breaker = Path(self._scratch.name) / "breaker.json"
        breaker.write_text(json.dumps({"reason": "scoped_missed_regression", "at": time.time()}), encoding="utf-8")
        patcher = mock.patch.object(check_all._runtime, "fast_gate_breaker_path", return_value=breaker)
        patcher.start()
        self.addCleanup(patcher.stop)
        self._patch("_plan", return_value=_plan())
        self._patch("_fast_gate_config", return_value=cfg)
        self._patch("_fast_gate_proof_ok", return_value=(True, []))
        target = Path(self._scratch.name) / "full-again.json"
        code, out, calls, started, _ = self._run(["--gate", "--base", "fork/main", "--report-json", str(target)],
                                                 test_outputs=dict(base.GREEN))
        self.assertEqual(code, 0, out)
        self.assertIn("GATE PASS（经完整检查", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(report["gate"]["via"], "full")
        self.assertTrue(any(r.startswith("circuit_breaker:") for r in report["gate"]["fast_gate"]["reasons"]))

    def test_removing_the_policy_file_returns_to_shadow_full_gate(self):
        # FAST-07 回滚：政策文件缺席＝shadow，gate 照旧完整检查并签 GATE_PASS
        self._patch("_plan", return_value=_plan())
        self._patch("_fast_gate_config", return_value=None)
        target = Path(self._scratch.name) / "shadow.json"
        code, out, calls, started, _ = self._run(["--gate", "--base", "fork/main", "--report-json", str(target)],
                                                 test_outputs=dict(base.GREEN))
        self.assertEqual(code, 0, out)
        self.assertIn("GATE PASS（经完整检查", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["gate"]["via"], report["verdict"]), ("full", "GATE_PASS"))
        self.assertFalse(report["gate"]["fast_gate"]["enabled"])
        # 影子对照行照记：有资格的候选走完整检查是影子证据的来源（FAST-01/04）
        shadow = Path(self._scratch.name) / "shadow.jsonl"
        rows = [json.loads(line) for line in shadow.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["kind"], rows[0]["verdict"], rows[0]["scoped_missed"]),
                         ("gate-shadow", "GATE_PASS", []))
        self.assertEqual(rows[0]["scoped_node"], ["tests/a.test.cjs"])


class ShadowMissRunTests(base._MainFixture, base._HandlerLeakGuard, unittest.TestCase):
    """影子对照的漏测样本：全量抓到 scoped 选集外的失败时，行必须如实记 scoped_missed。"""

    def setUp(self):
        super().setUp()
        for obj, attr, val in (
            (check_all._runtime, "fast_gate_shadow_path", Path(self._scratch.name) / "shadow.jsonl"),
            (check_all, "_target_ref_is_head_ancestor", True),
        ):
            patcher = mock.patch.object(obj, attr, return_value=val)
            patcher.start()
            self.addCleanup(patcher.stop)

    _run = base.CheckAllMainTests._run

    def test_full_failure_outside_scoped_selection_is_recorded_as_a_miss(self):
        self._patch("_plan", return_value=_plan())
        self._patch("_fast_gate_config", return_value=None)
        self._patch("_failed_files", side_effect=lambda is_node, *a, **k:
                    ([{"file": "tests/UNRELATED.test.cjs", "failures": 1}] if is_node else []))
        red = {"node-test": (1, "# tests 2\n# pass 1\n# fail 1\n# skipped 0\n# cancelled 0\n"),
               "python-test": (0, "Ran 1 test in 0.001s\n\nOK\n")}
        code, out, _, _, _ = self._run(["--gate", "--base", "fork/main"], test_outputs=red)
        self.assertEqual(code, 1, out)
        shadow = Path(self._scratch.name) / "shadow.jsonl"
        rows = [json.loads(line) for line in shadow.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["verdict"], rows[0]["scoped_missed"]), ("FAILED", ["tests/UNRELATED.test.cjs"]))

    def test_scoped_miss_on_an_eligible_enabled_gate_trips_the_breaker(self):
        # FAST-05：政策已启用、候选有资格（但 cohort 不匹配→scoped 没签），完整检查在 scoped 选集外
        # 抓到可定位的失败＝闭包有洞 → 自动熔断；熔断在=scoped 停签退回完整检查；显式再认证后恢复
        cfg = _cfg(self._scratch.name, cohorts=[{"dependency_groups": ["fam_pet"], "max_risk": "L2"}])
        breaker = Path(self._scratch.name) / "breaker.json"
        breaker_patcher = mock.patch.object(check_all._runtime, "fast_gate_breaker_path", return_value=breaker)
        breaker_patcher.start()
        self.addCleanup(breaker_patcher.stop)
        mismatch = _plan(dependency_groups=["fam_quota"],
                         dev=dict(_plan()["dev"], dependency_groups=["fam_quota"]))
        self._patch("_plan", return_value=mismatch)
        self._patch("_fast_gate_config", return_value=cfg)
        self._patch("_fast_gate_proof_ok", return_value=(True, []))
        self._patch("_failed_files", side_effect=lambda is_node, *a, **k:
                    ([{"file": "tests/UNRELATED.test.cjs", "failures": 1}] if is_node else []))
        red = {"node-test": (1, "# tests 2\n# pass 1\n# fail 1\n# skipped 0\n# cancelled 0\n"),
               "python-test": (0, "Ran 1 test in 0.001s\n\nOK\n")}
        code, out, _, _, _ = self._run(["--gate", "--base", "fork/main"], test_outputs=red)
        self.assertEqual(code, 1, out)
        self.assertIn("[熔断]", out)
        self.assertTrue(breaker.exists(), "漏测样本必须落成熔断状态")
        state = json.loads(breaker.read_text(encoding="utf-8"))
        self.assertEqual((state["schema"], state["reason"]),
                         (check_all.FAST_GATE_BREAKER_SCHEMA, "scoped_missed_regression"))
        self.assertEqual(state["details"]["missed"], ["tests/UNRELATED.test.cjs"])
        # 熔断在：下一次 gate（有资格、cohort 匹配）也退回完整检查，绝不 scoped
        self._patch("_plan", return_value=_plan())
        code2, out2, _, started2, _ = self._run(["--gate", "--base", "fork/main"], test_outputs=dict(base.GREEN))
        self.assertEqual((code2, sorted(started2)), (0, ["node-test", "python-test"]), out2)
        self.assertIn("GATE PASS（经完整检查", out2)

    def test_clear_breaker_flag_is_a_standalone_maintenance_action(self):
        # 显式再认证：删熔断状态文件恢复 scoped 资格（幂等）；与任何检查模式互斥（用法错误 2）
        self._patch("_install_terminate_handlers")
        breaker = Path(self._scratch.name) / "breaker.json"
        with mock.patch.object(check_all._runtime, "fast_gate_breaker_path", return_value=breaker):
            breaker.write_text(json.dumps({"schema": "zusage-fast-gate-breaker/1", "reason": "x"}), encoding="utf-8")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(check_all.main(["--clear-fast-gate-breaker"]), 0)
            self.assertFalse(breaker.exists(), "再认证删除熔断状态文件")
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(check_all.main(["--clear-fast-gate-breaker"]), 0, "文件已不在：幂等成功")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            try:
                code = check_all.main(["--clear-fast-gate-breaker", "--gate"])
            except SystemExit as exc:   # argparse 自身的退出路径也要认
                code = exc.code
            self.assertEqual(code, 2)
            self.assertIn("只能单独使用", err.getvalue())

    def test_q02b_audit_proof_alignment_target_advance_and_preflight_breaker(self):
        # Q02b MAJOR-3：proof 的 thresholds_met/out_of_budget/base_locatable/preflight_risk 必须全部在执法点核验
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(check_all, "ROOT", Path(tmp)):
            for field, bad_val, expect in (
                ("thresholds_met", False, "proof_thresholds_not_met"),
                ("out_of_budget", True, "proof_out_of_budget"),
                ("base_locatable", False, "proof_base_unlocatable"),
                ("preflight_risk", [{"head_sha": "a" * 40, "failed_steps": ["sync_plugin"]}], "proof_preflight_risk:1"),
            ):
                bad_proof = dict(PROOF, **{field: bad_val})
                rel, sha = _write_proof(tmp, bad_proof)
                cfg = {"schema": check_all.FAST_GATE_COHORT_SCHEMA, "mode": "enabled", "cohorts": [],
                       "proof_path": rel, "proof_sha256": sha}
                ok, reasons = check_all._fast_gate_proof_ok(cfg)
                self.assertFalse(ok, f"{field}={bad_val} 必须被 enablement 拒绝")
                self.assertIn(expect, reasons)

        # Q02b MAJOR-4：目标分支并行领先 HEAD 时裸 --gate 也要拦截 scoped
        cfg = _cfg(self._scratch.name)
        with mock.patch.object(check_all, "_fast_gate_config", return_value=cfg), \
             mock.patch.object(check_all, "_fast_gate_proof_ok", return_value=(True, [])), \
             mock.patch.object(check_all, "_fast_gate_breaker_active", return_value=None), \
             mock.patch.object(check_all, "_ledger_integrity_ok", return_value=True), \
             mock.patch.object(check_all, "_target_ref_is_head_ancestor", return_value=False):
            out = check_all._fast_gate_enablement(_plan())
        self.assertFalse(out["scoped_allowed"], "目标分支并行推进未合入时必须拒绝 scoped")
        self.assertIn("target_branch_advanced", out["reasons"])

        # R1 审查 MINOR-1：目标分支解析不了（None）＝证明不了未推进，同样 fail-closed
        with mock.patch.object(check_all, "_fast_gate_config", return_value=cfg), \
             mock.patch.object(check_all, "_fast_gate_proof_ok", return_value=(True, [])), \
             mock.patch.object(check_all, "_fast_gate_breaker_active", return_value=None), \
             mock.patch.object(check_all, "_ledger_integrity_ok", return_value=True), \
             mock.patch.object(check_all, "_target_ref_is_head_ancestor", return_value=None):
            out2 = check_all._fast_gate_enablement(_plan())
        self.assertFalse(out2["scoped_allowed"], "目标分支祖先状态未知时同样拒绝 scoped")
        self.assertIn("target_branch_unverified", out2["reasons"])

        # Q02b MAJOR-5：生产侧影子行必须检测预检层漏测（preflight_missed）
        plan = _plan(dev=dict(_plan()["dev"], required_quick_ids=[]))
        preflight_fail_report = {
            "run_id": "pre-1", "head_sha": "c" * 40, "base_sha": "b" * 40,
            "verdict": "FAILED", "failure_stage": "preflight", "risk_level": "L1",
            "selection": {"base_source": "trusted_anchor", "anchor_run_id": "anchor-run-1"},
            "steps": [{"id": "ui_lab_build", "exit_code": 1}],
            "suites": [],
        }
        row = check_all._fast_gate_shadow_row(plan, preflight_fail_report)
        self.assertEqual(row["preflight_missed"], ["ui_lab_build"], "不在 scoped 预检闭包内的预检失败必须记 preflight_missed")


if __name__ == "__main__":
    unittest.main()
