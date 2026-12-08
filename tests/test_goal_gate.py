# -*- coding: utf-8 -*-
"""goal_gate 薄编排层的契约：verdict 映射不美化、状态轴保守、远端只读拒认、复用判定按身份与内容。

覆盖面（AQE 2.0）：CORE-01/02/03、EXEC-01..10、DEL-01/02/03 —— 风险 L0–L4 路由不许自我降级、
evidence.schema.json 严格校验、七键内容绑定与报告防篡改、同脏文件改内容必须换身份、
远端保护+rulesets 只读解析 fail-closed、授权批文精确匹配与有界轮询、禁用远端命令审计（ADVISORY）、
五轴必需检查/缺陷台账/身份漂移阻塞、同候选单飞锁、run-manifest 生成。
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

goal_gate = load_module("goal_gate_under_test", ROOT / "scripts" / "goal_gate.py")


def _report(**over):
    report = {"verdict": "GATE_PASS", "complete": True, "reused": False, "run_id": "r1",
              "risk_level": "L1", "merge_evidence": False, "gate": {"via": "full"}}
    report.update(over)
    return report


def _full_key(**over):
    key = {field: hashlib.sha256(field.encode("utf-8")).hexdigest() for field in goal_gate.KEY_FIELDS}
    key.update(over)
    return key


def _make_git_repo(tmp):
    """最小真实 git 仓库夹具：候选身份与输入键的内容绑定用真内容验，不靠 mock 自证。"""
    repo = Path(tmp) / "repo"
    repo.mkdir(parents=True)

    def git(*args):
        subprocess.run(["git", "-C", str(repo)] + list(args), capture_output=True, timeout=30, check=True)

    git("init", "-q")
    git("config", "user.email", "t@example.com")
    git("config", "user.name", "t")
    (repo / "app.py").write_text("print(1)\n", encoding="utf-8")
    git("add", ".")
    git("commit", "-qm", "init")
    return repo


def _write_report(out_dir, name="gate-report.json", payload=None):
    path = Path(out_dir) / name
    path.write_text(json.dumps(payload if payload is not None else _report()), encoding="utf-8")
    return path


def _is_check_all_invocation(cmd):
    """cmd 形如 [python, -B, .../scripts/check_all.py, ...]；git 的 rev-parse HEAD:xxx 参数不算。"""
    return len(cmd) > 2 and str(cmd[2]).endswith("check_all.py")


def _stage(tmp, candidate_tree="t1", content_hash="b" * 64):
    out_dir = Path(tmp) / "evidence"
    out_dir.mkdir(parents=True, exist_ok=True)
    plan_payload = {"schema": goal_gate.PLAN_SCHEMA, "target_ref": "refs/remotes/fork/main",
                    "remote": {"requirement": "NOT_REQUIRED"},
                    "authorization": {"merge": False, "push": False},
                    "candidate": {"commit": "c" * 40, "tree": candidate_tree, "target": "refs/remotes/fork/main",
                                  "dirty_paths": [], "content_hash": content_hash},
                    "plan": {},
                    "input_key": {"source_closure_hash": "0" * 64}, "required_checks": ["code-gate"]}
    (out_dir / "plan.json").write_text(json.dumps(plan_payload, ensure_ascii=False), encoding="utf-8")
    return out_dir, plan_payload


def _evidence_record(out_dir, plan_payload, verdict="PASS"):
    """结构合法的证据夹具：真实报告文件 + 真实 SHA-256 + 新鲜时刻 + 七键与 verify 的重算一致。"""
    report = _write_report(out_dir)
    return {"schema": goal_gate.EVIDENCE_SCHEMA, "check_id": "code-gate", "kind": "code",
            "verdict": verdict, "observed_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "candidate": {k: plan_payload["candidate"][k]
                          for k in goal_gate.EVIDENCE_CANDIDATE_FIELDS},
            "input_key": goal_gate.input_key(out_dir.parent, {"plan": {}},
                                             goal_gate._contract_sha_for(plan_payload), None),
            "report": "gate-report.json", "report_sha256": goal_gate.sha256_file(report),
            "duration_ms": 1, "authority": "check_all run_id=r1 exit=0 verdict=GATE_PASS"}


class EvidenceVerdictTests(unittest.TestCase):
    def test_real_passes_map_to_pass_and_reuse_maps_to_reused_valid(self):
        self.assertEqual(goal_gate.evidence_verdict(_report()), "PASS")
        self.assertEqual(goal_gate.evidence_verdict(_report(verdict="FULL_PASS")), "PASS")
        self.assertEqual(goal_gate.evidence_verdict(_report(verdict="SCOPED_GATE_PASS")), "PASS")
        self.assertEqual(goal_gate.evidence_verdict(_report(reused=True)), "REUSED_VALID")
        self.assertEqual(goal_gate.evidence_verdict(_report(reused=True, verdict="FAILED")), "STALE")

    def test_incomplete_or_failed_or_blocked_never_beautified(self):
        self.assertEqual(goal_gate.evidence_verdict(_report(complete=False)), "BLOCKED",
                         "不完整的「通过」不是通过")
        self.assertEqual(goal_gate.evidence_verdict(_report(verdict="FAILED")), "FAIL")
        self.assertEqual(goal_gate.evidence_verdict(_report(verdict="STALE")), "STALE")
        self.assertEqual(goal_gate.evidence_verdict(_report(verdict="FULL_REQUIRED")), "BLOCKED")
        self.assertEqual(goal_gate.evidence_verdict(_report(verdict="NO_CHANGES")), "BLOCKED")
        self.assertEqual(goal_gate.evidence_verdict(None), "BLOCKED")


class StatusAxesTests(unittest.TestCase):
    def test_local_merge_remote_axes_are_conservative(self):
        code_gate = {"kind": "code", "verdict": "PASS"}
        # 未授权合并：永远 NOT_REQUESTED
        axes = goal_gate.status_axes([code_gate], "NOT_REQUIRED", {"merge": False})
        self.assertEqual((axes["local"], axes["merge"]), ("LOCAL_VERIFIED", "NOT_REQUESTED"))
        self.assertEqual((axes["remote"], axes["deploy"], axes["release"]),
                         ("NOT_REQUIRED", "NOT_REQUESTED", "NOT_REQUESTED"))
        # 授权合并 + 政策未知：BLOCKED_POLICY（DEL-02）
        axes2 = goal_gate.status_axes([code_gate], "UNKNOWN", {"merge": True})
        self.assertEqual(axes2["merge"], "BLOCKED_POLICY")
        # 授权合并 + 必需检查在途：PENDING_CI
        axes3 = goal_gate.status_axes([code_gate], "REQUIRED", {"merge": True})
        self.assertEqual(axes3["merge"], "PENDING_CI")
        # 本地有失败：FAILED，合并不给 READY
        axes4 = goal_gate.status_axes([{"kind": "code", "verdict": "FAIL"}], "NOT_REQUIRED", {"merge": True})
        self.assertEqual((axes4["local"], axes4["merge"]), ("FAILED", "BLOCKED_LOCAL"))
        # 无证据：NOT_RUN
        self.assertEqual(goal_gate.status_axes([], "NOT_REQUIRED", {"merge": True})["local"], "NOT_RUN")


class StatusAxesExtendedTests(unittest.TestCase):
    """CORE-03/DEL-02：必需检查、身份漂移、缺陷台账、远端状态都如实阻塞，绝不冒充通过。"""

    @staticmethod
    def _valid_pass():
        return {"schema": goal_gate.EVIDENCE_SCHEMA, "check_id": "code-gate", "kind": "code",
                "verdict": "PASS", "authority": "check_all", "observed_at": "2026-12-08T00:00:00+0800",
                "candidate": {"commit": "c" * 40, "tree": "t", "target": "r", "content_hash": "b" * 64},
                "input_key": _full_key(), "report": "r.json", "report_sha256": "a" * 64,
                "duration_ms": 1}

    def _ledger(self, tmp, rows):
        path = Path(tmp) / "defects.jsonl"
        path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
        return path

    def test_required_check_not_applicable_or_missing_is_blocked_never_local_verified(self):
        na = dict(self._valid_pass(), verdict="NOT_APPLICABLE", applicability_reason="predeclared")
        axes = goal_gate.status_axes([na], "NOT_REQUIRED", {"merge": True}, required_checks=["code-gate"])
        self.assertEqual(axes["local"], "BLOCKED", "必需检查标 N/A 不是通过（DEL-02）")
        self.assertEqual(axes["merge"], "BLOCKED_LOCAL")
        self.assertTrue(any(b["check_id"] == "code-gate" for b in axes["blockers"]))
        axes_missing = goal_gate.status_axes([], "NOT_REQUIRED", {"merge": True},
                                             required_checks=["code-gate"])
        self.assertEqual(axes_missing["local"], "BLOCKED")
        # 结构不合法的 PASS（缺必需字段）也不能顶必需检查
        broken = {"kind": "code", "verdict": "PASS", "check_id": "code-gate"}
        axes_broken = goal_gate.status_axes([broken], "NOT_REQUIRED", {"merge": True},
                                            required_checks=["code-gate"])
        self.assertEqual(axes_broken["local"], "BLOCKED")

    def test_valid_required_check_passes_and_merge_uses_remote_status(self):
        axes = goal_gate.status_axes([self._valid_pass()], "REQUIRED", {"merge": True},
                                     required_checks=["code-gate"], remote_status="PASS")
        self.assertEqual((axes["local"], axes["merge"], axes["remote"]),
                         ("LOCAL_VERIFIED", "READY_TO_MERGE", "PASS"))
        self.assertEqual(goal_gate.status_axes([self._valid_pass()], "REQUIRED", {"merge": True},
                                               required_checks=["code-gate"],
                                               remote_status="QUEUED")["merge"], "PENDING_CI")
        self.assertEqual(goal_gate.status_axes([self._valid_pass()], "REQUIRED", {"merge": True},
                                               required_checks=["code-gate"],
                                               remote_status="FAIL")["merge"], "BLOCKED_CI")

    def test_identity_drift_is_stale_and_merge_blocked(self):
        axes = goal_gate.status_axes([self._valid_pass()], "NOT_REQUIRED", {"merge": True},
                                     required_checks=["code-gate"], identity_ok=False)
        self.assertEqual((axes["local"], axes["merge"]), ("STALE", "BLOCKED_LOCAL"))

    def test_defect_ledger_open_or_fixed_blocks_until_independently_verified(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = [self._valid_pass()]
            p1_open = self._ledger(tmp, [{"id": "D1", "status": "OPEN", "severity": "P1"}])
            axes = goal_gate.status_axes(base, "NOT_REQUIRED", {"merge": True},
                                         defect_ledger_path=str(p1_open))
            self.assertEqual(axes["local"], "FAILED", "P1 仍 OPEN：FAILED")
            p3_open = self._ledger(tmp, [{"id": "D2", "status": "OPEN", "severity": "P3"}])
            self.assertEqual(goal_gate.status_axes(base, "NOT_REQUIRED", {"merge": True},
                                                   defect_ledger_path=str(p3_open))["local"], "BLOCKED")
            fixed = self._ledger(tmp, [{"id": "D3", "status": "FIXED", "severity": "P2"}])
            self.assertEqual(goal_gate.status_axes(base, "NOT_REQUIRED", {"merge": True},
                                                   defect_ledger_path=str(fixed))["local"], "BLOCKED",
                             "FIXED 未独立复核 ≠ 通过")
            verified = self._ledger(tmp, [{"id": "D4", "status": "VERIFIED", "severity": "P1"}])
            self.assertEqual(goal_gate.status_axes(base, "NOT_REQUIRED", {"merge": True},
                                                   defect_ledger_path=str(verified))["local"],
                             "LOCAL_VERIFIED")
            # 显式传入缺失或损坏的台账文件：fail-closed 阻塞，不得静默放行（对抗审查 Q02a M-2）
            missing_axes = goal_gate.status_axes(base, "NOT_REQUIRED", {"merge": True},
                                                 defect_ledger_path=str(Path(tmp) / "nope.jsonl"))
            self.assertEqual(missing_axes["local"], "BLOCKED")
            self.assertEqual(missing_axes["merge"], "BLOCKED_LOCAL")
            self.assertTrue(any("defect_ledger_unreadable" in str(b.get("reason")) for b in missing_axes["blockers"]))
            bad_ledger = Path(tmp) / "corrupt.json"
            bad_ledger.write_text("{broken-json", encoding="utf-8")
            bad_axes = goal_gate.status_axes(base, "NOT_REQUIRED", {"merge": True},
                                             defect_ledger_path=str(bad_ledger))
            self.assertEqual(bad_axes["local"], "BLOCKED")


class CandidateIdentityTests(unittest.TestCase):
    """EXEC-06/07/08、DEL-01：content_hash 绑定 tree + 未提交内容的真实摘要。"""

    def test_same_dirty_file_content_mutation_changes_content_hash(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_git_repo(tmp)
            (repo / "app.py").write_text("print(2)\n", encoding="utf-8")
            first = goal_gate.candidate_identity(repo, "refs/remotes/fork/main")
            self.assertIn("app.py", first["dirty_paths"])
            (repo / "app.py").write_text("print(3)\n", encoding="utf-8")
            second = goal_gate.candidate_identity(repo, "refs/remotes/fork/main")
            self.assertEqual(first["tree"], second["tree"], "tree 不变：同一 HEAD、未提交")
            self.assertNotEqual(first["content_hash"], second["content_hash"],
                                "同一路径改内容 content_hash 必须变（修复「改了不换键」的复用漏洞）")

    def test_untracked_file_and_new_commit_change_identity(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_git_repo(tmp)
            clean = goal_gate.candidate_identity(repo, "refs/remotes/fork/main")
            self.assertEqual(clean["dirty_paths"], [])
            self.assertEqual(sorted(clean),
                             ["commit", "content_hash", "dirty_paths", "target", "tree"])
            (repo / "new_untracked.py").write_text("x = 1\n", encoding="utf-8")
            dirty = goal_gate.candidate_identity(repo, "refs/remotes/fork/main")
            self.assertEqual(clean["tree"], dirty["tree"])
            self.assertNotEqual(clean["content_hash"], dirty["content_hash"],
                                "新增 untracked 文件必须换身份")
            subprocess.run(["git", "-C", str(repo), "add", "."], capture_output=True, check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-qm", "second"],
                           capture_output=True, check=True)
            committed = goal_gate.candidate_identity(repo, "refs/remotes/fork/main")
            self.assertNotEqual(clean["tree"], committed["tree"])
            self.assertNotEqual(clean["content_hash"], committed["content_hash"])


class InputKeyTests(unittest.TestCase):
    """EXEC-07：七键严格 64 位十六进制；source_closure 绑真实内容；environment 是完整快照摘要。"""

    def test_seven_fields_strict_hex_deterministic_and_content_bound(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_git_repo(tmp)
            plan_report = {"plan": {"changed_files": [{"path": "app.py", "statuses": ["M"]}],
                                    "head_sha": "h" * 40, "base_sha": "b" * 40,
                                    "dependency_groups": ["core"]}}
            contract_sha = goal_gate.sha256_bytes(b"contract-bytes")
            key1 = goal_gate.input_key(repo, plan_report, contract_sha, "v20.3.1")
            key2 = goal_gate.input_key(repo, plan_report, contract_sha, "v20.3.1")
            self.assertEqual(sorted(key1), sorted(goal_gate.KEY_FIELDS))
            for field in goal_gate.KEY_FIELDS:
                self.assertRegex(key1[field], r"^[a-f0-9]{64}$", field)
            self.assertEqual(key1, key2, "同输入必须同键（确定性）")
            snapshot = goal_gate.check_all._environment_snapshot("v20.3.1")
            self.assertIn("platform", snapshot)
            self.assertEqual(key1["environment_hash"],
                             goal_gate.check_all._environment_digest(snapshot),
                             "environment_hash 是完整环境快照摘要，不是只有 Node 版本字符串")
            (repo / "app.py").write_text("print(2)\n", encoding="utf-8")
            key3 = goal_gate.input_key(repo, plan_report, contract_sha, "v20.3.1")
            self.assertNotEqual(key1["source_closure_hash"], key3["source_closure_hash"],
                                "source_closure 绑定快照内容：同一改动路径改内容必须换键")

    def test_missing_or_non_hex_contract_hash_fails_fast(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_git_repo(tmp)
            with self.assertRaises(ValueError):
                goal_gate.input_key(repo, {"plan": {}}, None, "v20")
            with self.assertRaises(ValueError):
                goal_gate.input_key(repo, {"plan": {}}, "h" * 64, "v20")


class EvidenceSchemaTests(unittest.TestCase):
    """EXEC-07：contracts/evidence.schema.json 的结构性校验。"""

    @staticmethod
    def _minimal(**over):
        record = {"schema": goal_gate.EVIDENCE_SCHEMA, "check_id": "code-gate",
                  "candidate": {"commit": "c" * 40, "tree": "t1", "target": "refs/remotes/fork/main",
                                "content_hash": "b" * 64},
                  "input_key": _full_key(), "kind": "code", "verdict": "PASS",
                  "authority": "check_all run_id=r1", "observed_at": "2026-12-08T12:00:00+0800",
                  "report": "gate-report.json", "report_sha256": "a" * 64, "duration_ms": 12}
        record.update(over)
        return record

    def test_valid_record_passes(self):
        self.assertEqual(goal_gate.validate_evidence_record(self._minimal()), [])
        self.assertEqual(goal_gate.validate_evidence_record(
            self._minimal(verdict="REUSED_VALID", reused_from="a" * 64)), [])
        self.assertEqual(goal_gate.validate_evidence_record(
            self._minimal(verdict="NOT_APPLICABLE", applicability_reason="predeclared")), [])
        self.assertEqual(goal_gate.validate_evidence_record(
            self._minimal(notes="any", renderer_generation=None)), [])

    def test_additional_properties_rejected(self):
        self.assertIn("additional_property:scope_note",
                      goal_gate.validate_evidence_record(self._minimal(scope_note="via full")))
        broken = self._minimal()
        broken["candidate"]["dirty_paths"] = []
        self.assertIn("candidate.additional_property:dirty_paths",
                      goal_gate.validate_evidence_record(broken),
                      "candidate 必须精确是 {commit, tree, target, content_hash}")
        bad_key = self._minimal()
        bad_key["input_key"]["extra"] = "x"
        self.assertIn("input_key.additional_property:extra",
                      goal_gate.validate_evidence_record(bad_key))

    def test_conditional_fields_and_hash_shapes(self):
        self.assertIn("reused_from_required",
                      goal_gate.validate_evidence_record(self._minimal(verdict="REUSED_VALID")))
        self.assertIn("applicability_reason_required",
                      goal_gate.validate_evidence_record(self._minimal(verdict="NOT_APPLICABLE")))
        for bad in ("A" * 64, "a" * 63, "h" * 64, None, 123):
            self.assertIn("report_sha256",
                          goal_gate.validate_evidence_record(self._minimal(report_sha256=bad)),
                          f"report_sha256={bad!r} 必须拒绝：非 64 位小写十六进制")
        key = _full_key()
        key["test_hash"] = None
        self.assertIn("input_key.test_hash",
                      goal_gate.validate_evidence_record(self._minimal(input_key=key)))
        self.assertIn("candidate.content_hash",
                      goal_gate.validate_evidence_record(
                          self._minimal(candidate={"commit": "c", "tree": "t", "target": "r",
                                                   "content_hash": "ZZ" * 32})))
        self.assertIn("kind", goal_gate.validate_evidence_record(self._minimal(kind="perf")))
        self.assertIn("verdict", goal_gate.validate_evidence_record(self._minimal(verdict="GREAT")))
        self.assertEqual(goal_gate.validate_evidence_record("not-a-dict"), ["not_an_object"])

    def test_duration_guard(self):
        for bad in (-1, True, float("nan"), "12"):
            self.assertIn("duration_ms",
                          goal_gate.validate_evidence_record(self._minimal(duration_ms=bad)),
                          f"duration_ms={bad!r} 必须拒绝")


class CanReuseEvidenceTests(unittest.TestCase):
    """EXEC-07/08：schema 有效 + 真实 PASS + 报告防篡改 + 新鲜 + 七键一致；跨候选按政策。"""

    def _record(self, tmp, **over):
        report = Path(tmp) / "gate-report.json"
        report.write_text("report-bytes", encoding="utf-8")
        record = {"schema": goal_gate.EVIDENCE_SCHEMA, "check_id": "code-gate", "kind": "code",
                  "verdict": "PASS", "authority": "check_all run_id=r1 exit=0 verdict=GATE_PASS",
                  "observed_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                  "candidate": {"commit": "c" * 40, "tree": "t1", "target": "refs/remotes/fork/main",
                                "content_hash": "b" * 64},
                  "input_key": _full_key(),
                  "report": str(report), "report_sha256": goal_gate.sha256_file(report),
                  "duration_ms": 3}
        record.update(over)
        return record

    def _ctx(self, **over):
        context = {"check_id": "code-gate", "kind": "code",
                   "candidate": {"commit": "c" * 40, "tree": "t1", "target": "refs/remotes/fork/main",
                                 "content_hash": "b" * 64},
                   "input_key": _full_key(), "identity_frozen": True,
                   "closure_proved": False, "cross_candidate_allowed": False, "now": time.time()}
        context.update(over)
        return context

    def test_valid_pass_with_identical_candidate_is_reusable(self):
        with tempfile.TemporaryDirectory() as tmp:
            allowed, reasons = goal_gate.can_reuse_evidence(self._record(tmp), self._ctx())
            self.assertTrue(allowed, reasons)

    def test_tampered_report_file_invalidates_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            record = self._record(tmp)
            (Path(tmp) / "gate-report.json").write_text("tampered-bytes", encoding="utf-8")
            allowed, reasons = goal_gate.can_reuse_evidence(record, self._ctx())
            self.assertFalse(allowed)
            self.assertIn("report_integrity_failed", reasons, "报告被篡改：证据作废")

    def test_custom_report_verifier_and_verdict_and_schema_gates(self):
        with tempfile.TemporaryDirectory() as tmp:
            record = self._record(tmp)
            allowed, _ = goal_gate.can_reuse_evidence(record, self._ctx(),
                                                      report_verifier=lambda rec: False)
            self.assertFalse(allowed, "外部核验说报告不可信：不复用")
            reused = self._record(tmp, verdict="REUSED_VALID", reused_from="a" * 64)
            allowed2, reasons2 = goal_gate.can_reuse_evidence(reused, self._ctx())
            self.assertFalse(allowed2)
            self.assertIn("verdict_not_pass:REUSED_VALID", reasons2, "只有真实 PASS 可被复用")
            broken = self._record(tmp, scope_note="stray")
            allowed3, reasons3 = goal_gate.can_reuse_evidence(broken, self._ctx())
            self.assertFalse(allowed3)
            self.assertTrue(reasons3[0].startswith("schema_invalid"))

    def test_freshness_window_and_identity_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            record = self._record(tmp)
            self.assertTrue(goal_gate.can_reuse_evidence(record, self._ctx(now=time.time() + 100))[0])
            expired = self._record(tmp, observed_at="2026-01-01T00:00:00+0800")
            allowed, reasons = goal_gate.can_reuse_evidence(expired, self._ctx())
            self.assertFalse(allowed)
            self.assertIn("not_fresh", reasons)
            allowed2, _ = goal_gate.can_reuse_evidence(record, self._ctx(identity_frozen=False))
            self.assertFalse(allowed2, "身份没冻结绝不复用")

    def test_seven_key_and_check_identity_gates(self):
        with tempfile.TemporaryDirectory() as tmp:
            record = self._record(tmp)
            self.assertFalse(goal_gate.can_reuse_evidence(
                record, self._ctx(input_key=_full_key(test_hash="0" * 64)))[0], "任一键变即失效")
            self.assertFalse(goal_gate.can_reuse_evidence(record, self._ctx(check_id="other"))[0])
            self.assertFalse(goal_gate.can_reuse_evidence(record, self._ctx(kind="static"))[0])

    def test_cross_candidate_follows_policy(self):
        with tempfile.TemporaryDirectory() as tmp:
            other = {"commit": "d" * 40, "tree": "t2", "target": "refs/remotes/fork/main",
                     "content_hash": "e" * 64}
            record = self._record(tmp)
            allowed, _ = goal_gate.can_reuse_evidence(record, self._ctx(candidate=other))
            self.assertFalse(allowed, "跨候选默认拒绝（cross_candidate_default=deny）")
            allowed2, _ = goal_gate.can_reuse_evidence(
                record, self._ctx(candidate=other, closure_proved=True, cross_candidate_allowed=True))
            self.assertTrue(allowed2, "code 类在闭包已证明 + 显式允许时才可跨候选")
            host_record = self._record(tmp, kind="real_host")
            allowed3, reasons3 = goal_gate.can_reuse_evidence(
                host_record, self._ctx(kind="real_host", candidate=other,
                                       closure_proved=True, cross_candidate_allowed=True))
            self.assertFalse(allowed3)
            self.assertIn("cross_candidate_kind_forbidden", reasons3, "NON_CROSS 类永不跨候选")


class RiskClassificationTests(unittest.TestCase):
    """CORE-02：L4 只升不降；hint 绝不能降级；未知风险保守升级。"""

    @staticmethod
    def _plan_report(risk="L1", paths=()):
        return {"plan": {"risk_level": risk,
                         "changed_files": [{"path": p, "statuses": ["M"]} for p in paths]}}

    def test_base_risk_without_critical_paths_is_kept(self):
        result = goal_gate.classify_risk(self._plan_report("L1", ("plugins/pill.js", "tests/x.test.cjs")))
        self.assertEqual(result["risk"], "L1")
        self.assertFalse(result["escalated_to_l4"])
        self.assertFalse(result["risk_hint_ignored"])

    def test_critical_paths_escalate_to_l4(self):
        for path in ("scripts/goal_gate.py", "src/inject-main.cjs", "scripts/install.py",
                     "scripts/release_tool.py", "scripts/sync_plugin.py",
                     ".github/workflows/ci.yml", "scripts/check_all.py",
                     "scripts/check_impact_rules.json", "scripts/check_runtime.py"):
            result = goal_gate.classify_risk(self._plan_report("L0", (path,)))
            self.assertEqual(result["risk"], "L4", path)
            self.assertTrue(result["escalated_to_l4"])
            self.assertIn(path, result["critical_paths"])

    def test_unknown_risk_escalates_conservatively(self):
        self.assertEqual(goal_gate.classify_risk({"plan": {"changed_files": []}})["risk"], "L3")
        self.assertEqual(goal_gate.classify_risk(
            {"plan": {"changed_files": [{"path": "scripts/goal_gate.py"}]}})["risk"], "L4")

    def test_agent_hint_can_never_downgrade(self):
        contract = {"candidate_risk_hint": "L0"}
        result = goal_gate.classify_risk(
            self._plan_report("L1", ("scripts/goal_gate.py",)), contract)
        self.assertEqual(result["risk"], "L4", "hint=L0 降不了已升级的 L4")
        self.assertTrue(result["risk_hint_ignored"])
        result2 = goal_gate.classify_risk(self._plan_report("L1"), {"candidate_risk_hint": "L4"})
        self.assertEqual(result2["risk"], "L1", "hint 也不抬升计算值：风险只由改动决定")
        self.assertFalse(result2["risk_hint_ignored"])


class RemoteResolutionTests(unittest.TestCase):
    def test_slug_parsing_and_read_only_calls(self):
        calls = []

        def fake_run(cmd, cwd, timeout=900):
            calls.append(list(cmd))
            if "protection" in cmd[-1]:
                return 0, json.dumps({"required_status_checks": None}), ""
            if "/rules/" in cmd[-1]:
                return 0, json.dumps([]), ""
            raise AssertionError(cmd)

        with mock.patch.object(goal_gate, "run", side_effect=fake_run):
            req, detail = goal_gate.resolve_remote("https://github.com/ByteRax/zcode-token-usage-statusbar.git", "main")
        self.assertEqual(req, "NOT_REQUIRED")
        self.assertEqual(calls, [
            ["gh", "api", "repos/ByteRax/zcode-token-usage-statusbar/branches/main/protection"],
            ["gh", "api", "repos/ByteRax/zcode-token-usage-statusbar/rules/branches/main"]],
            "恰好两条只读 GET（protection + rulesets）；无 dispatch/watch/写方法的调用形状")
        for call in calls:
            self.assertNotIn("-X", call)
            self.assertNotIn("--request", call)
        self.assertIn("rulesets", detail["evidence"])

    def test_required_contexts_surfaced_from_protection_and_rulesets(self):
        def dispatcher(cmd, cwd, timeout=900):
            target = cmd[-1]
            if "protection" in target:
                return 0, json.dumps({"required_status_checks": {"contexts": ["Tests"], "strict": True}}), ""
            if "/rules/" in target:
                return 0, json.dumps([{"name": "main-rules", "rules": [{"type": "merge_queue"}]}]), ""
            raise AssertionError(cmd)

        with mock.patch.object(goal_gate, "run", side_effect=dispatcher):
            req, detail = goal_gate.resolve_remote("https://github.com/x/y", "main")
        self.assertEqual(req, "REQUIRED")
        self.assertEqual(detail["contexts"], ["Tests"])
        self.assertIn("branch_protection", detail["sources"])
        self.assertIn("ruleset:main-rules:merge_queue", detail["sources"])

    def test_ruleset_required_status_checks_also_require(self):
        def dispatcher(cmd, cwd, timeout=900):
            target = cmd[-1]
            if "protection" in target:
                return 0, json.dumps({"required_status_checks": None}), ""
            return 0, json.dumps([{"name": "rs", "rules": [{"type": "required_status_checks",
                                                            "parameters": {"status_check_contexts": ["gate"]}}]}]), ""

        with mock.patch.object(goal_gate, "run", side_effect=dispatcher):
            req, detail = goal_gate.resolve_remote("https://github.com/x/y", "main")
        self.assertEqual((req, detail["contexts"]), ("REQUIRED", ["gate"]),
                         "rulesets 要求检查同样是必需：不能只看分支保护")

    def test_failures_are_unknown_fail_closed(self):
        with mock.patch.object(goal_gate, "run", return_value=(1, "", "403 Forbidden")):
            req, detail = goal_gate.resolve_remote("https://github.com/x/y", "main")
        self.assertEqual(req, "UNKNOWN", "读不到保护配置≠没有要求：UNKNOWN 不是 NOT_REQUIRED")
        self.assertTrue(detail["reason"].startswith("protection_read_failed"))
        self.assertEqual(goal_gate.resolve_remote(None, "main")[0], "UNKNOWN")
        with mock.patch.object(goal_gate, "run", return_value=(-1, "", "TimeoutExpired: timed out")):
            self.assertEqual(goal_gate.resolve_remote("https://github.com/x/y", "main")[0], "UNKNOWN")
        # rulesets 读失败/坏 JSON 同样 fail-closed：不能拿「一半真相」当 NOT_REQUIRED
        def protection_ok_rules_fail(cmd, cwd, timeout=900):
            if "protection" in cmd[-1]:
                return 0, json.dumps({"required_status_checks": None}), ""
            return 1, "", "boom"

        with mock.patch.object(goal_gate, "run", side_effect=protection_ok_rules_fail):
            req2, detail2 = goal_gate.resolve_remote("https://github.com/x/y", "main")
        self.assertEqual(req2, "UNKNOWN")
        self.assertTrue(detail2["reason"].startswith("rulesets_read_failed"))
        with mock.patch.object(goal_gate, "run",
                               return_value=(0, json.dumps({"required_status_checks": None}), "")):
            req3, detail3 = goal_gate.resolve_remote("https://github.com/x/y", "main")
        self.assertEqual((req3, detail3["reason"]), ("UNKNOWN", "rulesets_unparsable"))


class RemoteGrantTests(unittest.TestCase):
    """EXEC-02/03/04/10：批文精确匹配、一次性、预算有限；既有 run 只认精确 GRANT_ID。"""

    @staticmethod
    def _request(**over):
        request = {"requirement": "REQUIRED", "repo": "o/r", "workflow": "ci.yml",
                   "ref": "refs/heads/main", "sha": "a" * 40, "platform_scope": "darwin-arm64"}
        request.update(over)
        return request

    @staticmethod
    def _grant(**over):
        grant = {"repo": "o/r", "workflow": "ci.yml", "ref": "refs/heads/main", "sha": "a" * 40,
                 "platform_scope": "darwin-arm64", "user_grant_verified": True, "fresh": True,
                 "max_dispatch": 1, "retry_scope": "approved_failed_jobs_only", "wait_budget_s": 300}
        grant.update(over)
        return grant

    def test_valid_grant_dispatches_exactly_once(self):
        self.assertEqual(goal_gate.remote_action(self._request(), self._grant()), "DISPATCH_ONCE")
        ok, reasons = goal_gate.validate_remote_grant(self._request(), self._grant())
        self.assertTrue(ok, reasons)
        self.assertEqual(goal_gate.remote_action(self._request(), self._grant(), dispatched=1),
                         "DENIED", "同一批文第二次分派必须拒绝")
        self.assertEqual(goal_gate.remote_action(self._request(requirement="NOT_REQUIRED"),
                                                 self._grant()), "NO_DISPATCH")
        self.assertEqual(goal_gate.remote_action(self._request(sha=None), self._grant()),
                         "BLOCKED_IDENTITY")

    def test_scope_and_state_gates(self):
        for field in goal_gate.GRANT_ID:
            grant = self._grant(**{field: "other"})
            ok, reasons = goal_gate.validate_remote_grant(self._request(), grant)
            self.assertFalse(ok)
            self.assertIn(f"scope_mismatch:{field}", reasons)
        for over in ({"user_grant_verified": False}, {"fresh": False}, {"max_dispatch": 2},
                     {"retry_scope": ""}, {"retry_scope": []}, {"retry_scope": None},
                     {"wait_budget_s": float("inf")}, {"wait_budget_s": float("nan")},
                     {"wait_budget_s": 0}, {"wait_budget_s": -5}, {"wait_budget_s": True},
                     {"wait_budget_s": "300"}, {"wait_budget_s": 3601}):
            ok, _ = goal_gate.validate_remote_grant(self._request(), self._grant(**over))
            self.assertFalse(ok, over)
        self.assertTrue(goal_gate.validate_remote_grant(self._request(), self._grant(wait_budget_s=3600))[0],
                        "3600 秒（含）以内是合法预算")
        expired = self._grant(expires_at=1000.0)
        ok, reasons = goal_gate.validate_remote_grant(self._request(), expired, now=2000.0)
        self.assertFalse(ok)
        self.assertIn("grant_expired", reasons)
        ok2, _ = goal_gate.validate_remote_grant(self._request(), expired, now=500.0)
        self.assertTrue(ok2, "expires_at 在 now 之前才算过期")

    def test_existing_run_reuse_rules(self):
        req = self._request()
        existing = {"repo": "o/r", "workflow": "ci.yml", "ref": "refs/heads/main", "sha": "a" * 40,
                    "platform_scope": "darwin-arm64"}
        self.assertEqual(goal_gate.remote_action(req, existing=dict(existing, status="QUEUED")),
                         "USE_EXISTING_PENDING")
        self.assertEqual(goal_gate.remote_action(req, existing=dict(existing, status="IN_PROGRESS")),
                         "USE_EXISTING_PENDING")
        self.assertEqual(goal_gate.remote_action(req, existing=dict(existing, status="PASS",
                                                                   verified=True)),
                         "USE_EXISTING_PASS")
        self.assertEqual(goal_gate.remote_action(req, existing=dict(existing, status="PASS",
                                                                   verified=False)),
                         "BLOCKED_EXISTING_UNVERIFIED", "未核验的 PASS 不许复用")
        self.assertEqual(goal_gate.remote_action(req, existing=dict(existing, status="FAIL")),
                         "RECORD_EXISTING_RESULT")
        self.assertEqual(goal_gate.remote_action(req, existing=dict(existing, status="CANCELLED")),
                         "RECORD_EXISTING_RESULT")

    def test_wrong_sha_existing_run_is_never_reused(self):
        wrong = {"repo": "o/r", "workflow": "ci.yml", "ref": "refs/heads/main", "sha": "f" * 40,
                 "platform_scope": "darwin-arm64", "status": "PASS", "verified": True}
        decision = goal_gate.remote_action(self._request(), self._grant(), existing=wrong)
        self.assertNotIn(decision, ("USE_EXISTING_PASS", "USE_EXISTING_PENDING"),
                         "SHA 不匹配的既有 run 绝不复用")
        self.assertEqual(decision, "DISPATCH_ONCE", "走批文另起一次（至多一次）分派")


class RemoteAuditTests(unittest.TestCase):
    """EXEC-01/RED-01/02：禁用形状审计；enforcement 如实标 ADVISORY（同权限只能劝阻）。"""

    def test_forbidden_shapes_rejected(self):
        for argv in (("gh", "workflow", "run", "-f", "x=y"),
                     ("gh", "run", "rerun", "123"),
                     ("gh", "run", "watch", "123"),
                     ("gh", "pr", "checks", "123", "--watch"),
                     ("gh", "api", "-X", "POST",
                      "repos/o/r/actions/workflows/ci.yml/dispatches")):
            ok, violations = goal_gate.audit_remote_command(argv)
            self.assertFalse(ok, argv)
            self.assertTrue(violations, argv)

    def test_read_only_shapes_and_authorized_dispatch(self):
        ok, violations = goal_gate.audit_remote_command(
            ("gh", "api", "repos/o/r/branches/main/protection"))
        self.assertTrue(ok, violations)
        ok2, _ = goal_gate.audit_remote_command(("gh", "api", "repos/o/r/rules/branches/main"))
        self.assertTrue(ok2)
        ok3, _ = goal_gate.audit_remote_command(("gh", "run", "view", "123"))
        self.assertTrue(ok3, "只读查看放行")
        dispatch = ("gh", "api", "-X", "POST", "repos/o/r/actions/workflows/ci.yml/dispatches")
        ok4, _ = goal_gate.audit_remote_command(dispatch, dispatch_authorized=True)
        self.assertTrue(ok4, "批文通过 DISPATCH_ONCE 后才放行 dispatch")
        ok5, _ = goal_gate.audit_remote_command(("gh", "run", "watch", "1"), dispatch_authorized=True)
        self.assertFalse(ok5, "dispatch 授权放不开 watch：watch 永远禁用")

    def test_enforcement_is_honestly_advisory(self):
        self.assertEqual(goal_gate.REMOTE_AUDIT_ENFORCEMENT, "ADVISORY")


class _FakeClock(object):
    def __init__(self):
        self.now = 0.0

    def clock(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class BoundedPollTests(unittest.TestCase):
    """EXEC-10：查询次数与等待预算双重有界；终态即返；耗尽如实 PENDING_CI。"""

    def test_terminal_status_returns_immediately(self):
        fake = _FakeClock()
        calls = []

        def query_fn(i):
            calls.append(i)
            return None if i == 1 else {"status": "PASS", "run_id": "r9",
                                        "run_url": "http://x/9", "sha": "a" * 40}

        result = goal_gate.bounded_remote_poll(query_fn, max_queries=5, backoff_s=(30, 60, 120),
                                               wait_budget_s=300,
                                               sleep_fn=fake.sleep, clock_fn=fake.clock)
        self.assertEqual(result["status"], "PASS")
        self.assertEqual(result["queries"], 2)
        self.assertEqual(result["run_id"], "r9")
        self.assertEqual(result["recovery_cmd"], "gh run view r9")
        self.assertEqual(fake.now, 30.0, "只等了一次 backoff")

    def test_budget_exhaustion_returns_pending_ci_bounded(self):
        fake = _FakeClock()
        result = goal_gate.bounded_remote_poll(
            lambda i: {"status": "QUEUED", "run_id": "r1"}, max_queries=5,
            backoff_s=(30, 60, 120), wait_budget_s=300, sleep_fn=fake.sleep, clock_fn=fake.clock)
        self.assertEqual(result["status"], "PENDING_CI", "排队不是通过")
        self.assertEqual(result["queries"], 5)
        self.assertEqual(result["elapsed_s"], 300.0)
        self.assertEqual(result["reason"], "wait_budget_exhausted")

    def test_max_queries_bounds_even_with_huge_budget(self):
        fake = _FakeClock()
        result = goal_gate.bounded_remote_poll(lambda i: {"status": "IN_PROGRESS"}, max_queries=2,
                                               backoff_s=(30,), wait_budget_s=10_000,
                                               sleep_fn=fake.sleep, clock_fn=fake.clock)
        self.assertEqual((result["status"], result["queries"], result["reason"]),
                         ("PENDING_CI", 2, "max_queries"))

    def test_zero_or_invalid_budget_never_sleeps(self):
        fake = _FakeClock()
        result = goal_gate.bounded_remote_poll(lambda i: {"status": "QUEUED"}, max_queries=5,
                                               wait_budget_s=0,
                                               sleep_fn=fake.sleep, clock_fn=fake.clock)
        self.assertEqual((result["status"], result["queries"], fake.now),
                         ("PENDING_CI", 1, 0.0))
        fake2 = _FakeClock()
        result2 = goal_gate.bounded_remote_poll(lambda i: {"status": "QUEUED"}, max_queries=5,
                                                wait_budget_s=float("inf"),
                                                sleep_fn=fake2.sleep, clock_fn=fake2.clock)
        self.assertEqual((result2["status"], fake2.now), ("PENDING_CI", 0.0), "inf 预算按零处理")

    def test_query_error_is_pending_not_pass(self):
        fake = _FakeClock()

        def boom(_i):
            raise RuntimeError("network down")

        result = goal_gate.bounded_remote_poll(boom, max_queries=3, wait_budget_s=100,
                                               sleep_fn=fake.sleep, clock_fn=fake.clock)
        self.assertEqual(result["status"], "PENDING_CI")
        self.assertTrue(result["reason"].startswith("query_error"))


class VerifyReuseTests(unittest.TestCase):
    """verify 的复用判定：同候选身份不重跑（EXEC-08）；--force 才重跑。端到端用打桩的 check_all 子进程。"""

    def test_second_verify_with_unchanged_candidate_reuses_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = _stage(tmp)
            record = _evidence_record(out_dir, plan_payload)
            (out_dir / "evidence.json").write_text(json.dumps([record]), encoding="utf-8")

            def forbidden(cmd, *_a, **_k):
                if _is_check_all_invocation(cmd):
                    raise AssertionError("同候选身份不应重跑 gate")
                return 1, "", "mock: not a git repository"   # git 只读调用与夹具环境一致地失败

            argv = ["verify", "--evidence", str(out_dir), "--repo", tmp]
            with mock.patch.object(goal_gate, "run", side_effect=forbidden), \
                 mock.patch.object(goal_gate, "candidate_identity", return_value=plan_payload["candidate"]):
                code = goal_gate.main(argv)
            self.assertEqual(code, 0)
            stored = json.loads((out_dir / "evidence.json").read_text(encoding="utf-8"))
            self.assertEqual(stored[-1]["verdict"], "REUSED_VALID")
            self.assertEqual(stored[-1]["reused_from"], record["report_sha256"],
                             "REUSED_VALID 必须带来源（evidence 契约）")

    def test_same_tree_with_changed_dirty_content_must_not_reuse(self):
        # 对抗审查 2026-12-08 R1（MAJOR）：同 HEAD 下改未提交源码——tree 不变但 content_hash 变了；
        # 只比 tree 会直接复用旧 PASS、绕过 check_all 的指纹/快照链整体防护。必须真跑。
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = _stage(tmp)
            record = _evidence_record(out_dir, plan_payload)
            (out_dir / "evidence.json").write_text(json.dumps([record]), encoding="utf-8")
            now_identity = dict(plan_payload["candidate"], content_hash="e" * 64,
                                dirty_paths=["scripts/new_change.py"])
            ran = []
            argv = ["verify", "--evidence", str(out_dir), "--repo", tmp]
            with mock.patch.object(goal_gate, "run", side_effect=lambda *a, **k: (ran.append(a), 0, "", "")[1:]), \
                 mock.patch.object(goal_gate, "candidate_identity", return_value=now_identity), \
                 mock.patch.object(goal_gate, "sha256_file", return_value="d" * 64):
                code = goal_gate.main(argv)
            self.assertEqual(code, 0)
            self.assertTrue(ran, "content_hash 变了必须真跑 check_all（不能只比 tree）")
            stored = json.loads((out_dir / "evidence.json").read_text(encoding="utf-8"))
            self.assertEqual(stored[0]["candidate"]["content_hash"], now_identity["content_hash"],
                             "证据替换成新候选身份（不混证据）")

    def test_changed_candidate_replans_and_verifies(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = _stage(tmp, candidate_tree="t-old", content_hash="c2" * 32)
            now_identity = dict(plan_payload["candidate"], tree="t-new", content_hash="e2" * 32)
            _write_report(out_dir)

            def fake_run(cmd, cwd, timeout=900):
                if _is_check_all_invocation(cmd):
                    self.assertIn("--gate", cmd, "重跑走 check_all --gate 收口（唯一入口）")
                    self.assertIn("--lock-timeout", cmd)
                    return 0, "", ""
                return 1, "", "mock: not a git repository"   # git 只读调用与夹具环境一致地失败

            argv = ["verify", "--evidence", str(out_dir), "--repo", tmp]
            with mock.patch.object(goal_gate, "run", side_effect=fake_run), \
                 mock.patch.object(goal_gate, "candidate_identity", return_value=now_identity), \
                 mock.patch.object(goal_gate, "sha256_file", return_value="f" * 64):
                code = goal_gate.main(argv)
            self.assertEqual(code, 0)
            stored = json.loads((out_dir / "evidence.json").read_text(encoding="utf-8"))
            self.assertEqual(len(stored), 1, "旧候选证据被替换（不混证据）")
            self.assertEqual((stored[0]["verdict"], stored[0]["candidate"]["tree"]), ("PASS", "t-new"))

    def test_failing_gate_maps_to_fail_exit_nonzero(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = _stage(tmp)
            def fake_fail_run(cmd, cwd, timeout=1800):
                if "--report-json" in cmd:
                    Path(cmd[cmd.index("--report-json") + 1]).write_text(
                        json.dumps(_report(verdict="FAILED", complete=False)), encoding="utf-8")
                return 1, "", ""
            argv = ["verify", "--evidence", str(out_dir), "--repo", tmp]
            with mock.patch.object(goal_gate, "run", side_effect=fake_fail_run), \
                 mock.patch.object(goal_gate, "candidate_identity", return_value=plan_payload["candidate"]), \
                 mock.patch.object(goal_gate, "sha256_file", return_value="c" * 64):
                code = goal_gate.main(argv)
            self.assertEqual(code, 1, "失败验证退出码非零：不用管道尾状态吞掉")
            stored = json.loads((out_dir / "evidence.json").read_text(encoding="utf-8"))
            self.assertEqual(stored[0]["verdict"], "FAIL")


class VerifySingleFlightTests(unittest.TestCase):
    """CORE-03：同一候选收口串行；拿不到锁 exit 4 + BLOCKED_LOCK，绝不删别人的锁。"""

    def test_lock_contention_returns_blocked_lock_without_touching_other_locks(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = _stage(tmp)
            plan_payload["lock_timeout_s"] = 0.3
            (out_dir / "plan.json").write_text(json.dumps(plan_payload, ensure_ascii=False),
                                               encoding="utf-8")
            lock_path = out_dir / ("gate-" + plan_payload["candidate"]["content_hash"][:16] + ".lock")
            other_lock = out_dir / "gate-ffffffffffffffff.lock"
            holder = goal_gate.check_all._runtime.HeavyRunLock(lock_path, timeout_s=1.0).acquire()
            other = goal_gate.check_all._runtime.HeavyRunLock(other_lock, timeout_s=1.0).acquire()
            argv = ["verify", "--evidence", str(out_dir), "--repo", tmp]

            def forbidden(cmd, *_a, **_k):
                if _is_check_all_invocation(cmd):
                    raise AssertionError("拿不到锁就不该起 gate 子进程")
                return 1, "", "mock: not a git repository"   # git 只读调用放行（按夹具环境失败）

            with mock.patch.object(goal_gate, "run", side_effect=forbidden), \
                 mock.patch.object(goal_gate, "candidate_identity",
                                   return_value=plan_payload["candidate"]):
                code = goal_gate.main(argv)
            self.assertEqual(code, 4, "锁被占：exit 4 + BLOCKED_LOCK")
            self.assertTrue(lock_path.exists(), "不删别人的锁文件")
            owner = json.loads(Path(str(lock_path) + ".owner.json").read_text(encoding="utf-8"))
            self.assertEqual(owner.get("pid"), os.getpid(), "owner 元数据仍是原持锁者的")
            self.assertTrue(other_lock.exists(), "别的候选的锁不受影响")
            holder.release()
            other.release()
            self.assertTrue(lock_path.exists(), "release 只解锁不删文件")


class RunManifestTests(unittest.TestCase):
    """CORE-03/EXEC-04/DEL-02/03：status 与 report 都产出 run-manifest.json（模板形状）。"""

    def test_status_and_report_write_run_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = _stage(tmp)
            record = _evidence_record(out_dir, plan_payload)
            (out_dir / "evidence.json").write_text(json.dumps([record]), encoding="utf-8")
            self.assertEqual(goal_gate.main(["status", "--evidence", str(out_dir)]), 0)
            manifest = json.loads((out_dir / "run-manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["schema"], "raxbox.aqe.run/1")
            for key in ("run_id", "base", "candidate_commit", "candidate_tree", "candidate_content_hash",
                        "contract_hash", "policy_hash", "environment_hash", "risk", "route",
                        "anchor_id", "selected_checks", "required_checks", "reports", "defect_ledger",
                        "timing_ms", "local", "merge", "remote", "deploy", "release", "blockers"):
                self.assertIn(key, manifest, key)
            self.assertEqual(manifest["candidate_commit"], plan_payload["candidate"]["commit"])
            self.assertEqual(manifest["candidate_content_hash"], plan_payload["candidate"]["content_hash"])
            self.assertEqual(manifest["required_checks"], ["code-gate"])
            self.assertEqual(manifest["selected_checks"], ["code-gate"])
            self.assertEqual(manifest["reports"][0]["sha256"], record["report_sha256"])
            self.assertEqual(manifest["local"], "LOCAL_VERIFIED")
            self.assertEqual(manifest["blockers"], [])
            self.assertIsInstance(manifest["timing_ms"]["test"], (int, float))
            self.assertEqual(goal_gate.main(["report", "--evidence", str(out_dir)]), 0)
            self.assertTrue((out_dir / "delivery-draft.md").exists())
            self.assertTrue((out_dir / "run-manifest.json").exists(), "report 也刷新 run-manifest")


class AdversarialAuditRegressionTests(unittest.TestCase):
    """Q02a 对抗审查修复锁回归：B-1 遗留旧报告+超时拒签 PASS、M-1 API 隐式 POST 与 rerun 写端点拦截。"""

    def test_stale_report_after_gate_timeout_or_crash_is_never_signed_pass(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = _stage(tmp)
            # 模拟上一次 verify 遗留在盘上的陈旧 GATE_PASS 报告
            (out_dir / "gate-report.json").write_text(json.dumps(_report()), encoding="utf-8")
            # 本次 gate 子进程超时崩溃（exit=-1，不写出本次临时报告文件）
            with mock.patch.object(goal_gate, "run", return_value=(-1, "", "TimeoutExpired")), \
                 mock.patch.object(goal_gate, "candidate_identity", return_value=plan_payload["candidate"]):
                with self.assertRaises(SystemExit) as ctx:
                    goal_gate.main(["verify", "--evidence", str(out_dir), "--repo", tmp])
            self.assertIn("没有产出本次报告", str(ctx.exception))
            self.assertFalse((out_dir / "evidence.json").exists(), "超时绝不能把旧 gate-report.json 签成新 PASS")

    def test_nonzero_gate_exit_with_pass_report_is_downgraded_to_fail(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = _stage(tmp)
            def fake_run(cmd, cwd, timeout=1800):
                if "--report-json" not in cmd:
                    return 1, "", ""
                rep_idx = cmd.index("--report-json") + 1
                Path(cmd[rep_idx]).write_text(json.dumps(_report()), encoding="utf-8")
                return 1, "", "nonzero"
            with mock.patch.object(goal_gate, "run", side_effect=fake_run), \
                 mock.patch.object(goal_gate, "candidate_identity", return_value=plan_payload["candidate"]):
                code = goal_gate.main(["verify", "--evidence", str(out_dir), "--repo", tmp])
            self.assertEqual(code, 1)
            stored = json.loads((out_dir / "evidence.json").read_text(encoding="utf-8"))
            self.assertEqual(stored[0]["verdict"], "FAIL", "子进程非零退出绝不签 PASS")

    def test_audit_remote_command_blocks_rerun_api_and_implicit_post(self):
        ok1, v1 = goal_gate.audit_remote_command(["gh", "api", "repos/o/r/actions/runs/123/rerun", "-X", "POST"])
        self.assertFalse(ok1, "actions/runs/*/rerun -X POST 必须拦截")
        self.assertIn("write_api:POST", v1)
        ok2, v2 = goal_gate.audit_remote_command(["gh", "api", "repos/o/r/actions/workflows/ci.yml/dispatches", "-f", "ref=main"])
        self.assertFalse(ok2, "gh api 带 -f 隐式 POST 必须拦截")
        self.assertIn("write_api:IMPLICIT_POST", v2)
        ok3, v3 = goal_gate.audit_remote_command(["gh", "api", "repos/o/r/actions/runs/123/rerun-failed-jobs", "--field", "enable_debug_logging=true"])
        self.assertFalse(ok3, "rerun-failed-jobs --field 隐式 POST 必须拦截")
        self.assertIn("write_api:IMPLICIT_POST", v3)
        ok_get, _ = goal_gate.audit_remote_command(["gh", "api", "repos/o/r/actions/runs/123/rerun", "-X", "GET"])
        self.assertTrue(ok_get, "显式只读 GET 不误伤")

    def test_audit_remote_command_blocks_attached_short_flag_and_graphql_mutation(self):
        # R1 审查 MAJOR-1：gh/pflag 接受附着式短标志，graphql mutation 是另一种写入面
        ok1, v1 = goal_gate.audit_remote_command(
            ["gh", "api", "-XPOST", "repos/o/r/actions/workflows/ci.yml/dispatches"])
        self.assertFalse(ok1, "附着式 -XPOST ≡ -X POST：必须拦截")
        self.assertIn("write_api:POST", v1)
        ok2, v2 = goal_gate.audit_remote_command(
            ["gh", "api", "-x=POST", "repos/o/r/actions/runs/7/rerun"])
        self.assertFalse(ok2, "附着式 -x=POST 必须拦截")
        self.assertIn("write_api:POST", v2)
        ok3, v3 = goal_gate.audit_remote_command(
            ["gh", "api", "graphql", "-f",
             "query=mutation { rerunWorkflowRunAttempt(input: {id: \"1\"}) { success } }"])
        self.assertFalse(ok3, "graphql 恒为 POST，query 含 mutation ＝写入面：必须拦截")
        self.assertIn("write_api:GRAPHQL_MUTATION", v3)
        ok4, v4 = goal_gate.audit_remote_command(["gh", "api", "graphql", "-f", "query=query { viewer { login } }"])
        self.assertFalse(ok4, "graphql 只读 query 仍带隐式 POST 字段：保守拦 IMPLICIT_POST")
        self.assertIn("write_api:IMPLICIT_POST", v4)
        ok5, _ = goal_gate.audit_remote_command(["gh", "api", "graphql"])
        self.assertTrue(ok5, "裸 graphql 端点无字段无 mutation：不虚构违规")


    def test_head_sha_mismatch_report_is_signed_stale_never_pass(self):
        # R2 审查 F2：gate 报告的 head_sha 与当前候选身份不符 → STALE（绝不签 PASS）
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = _stage(tmp)

            def fake_run(cmd, cwd, timeout=1800):
                if "--report-json" in cmd:
                    Path(cmd[cmd.index("--report-json") + 1]).write_text(
                        json.dumps(_report(head_sha="d" * 40)), encoding="utf-8")
                return 0, "", ""

            with mock.patch.object(goal_gate, "run", side_effect=fake_run), \
                 mock.patch.object(goal_gate, "candidate_identity", return_value=plan_payload["candidate"]), \
                 mock.patch.object(goal_gate, "sha256_file", return_value="e" * 64):
                code = goal_gate.main(["verify", "--evidence", str(out_dir), "--repo", tmp])
            self.assertEqual(code, 1, "head_sha 不符＝陈旧证据，退出码非零")
            stored = json.loads((out_dir / "evidence.json").read_text(encoding="utf-8"))
            self.assertEqual(stored[0]["verdict"], "STALE", "报告 head_sha 与候选不符：STALE 而非 PASS")


class PlanSmokeTests(unittest.TestCase):
    def test_real_plan_is_read_only_and_writes_payload(self):
        # 真实只读冒烟：对本仓库（当前 worktree）跑 plan；不拿锁、不跑测试、不写仓库。
        # WDA-142：屏蔽远端分支保护网络探测（RemoteResolutionTests 已单独覆盖 gh api 契约），
        # 避免单测发起真实 GitHub API 请求或在离线环境白等 15s 超时。
        real_run = goal_gate.run

        def local_only_run(cmd, cwd, timeout=900):
            if cmd and cmd[0] == "gh":
                raise AssertionError(f"PlanSmokeTests 不应发起真实 gh 外网调用：{cmd!r}")
            return real_run(cmd, cwd, timeout=timeout)

        with tempfile.TemporaryDirectory() as tmp:
            contract = Path(tmp) / "contract.json"
            contract.write_text(json.dumps({"schema": "raxbox.aqe.goal/1",
                                            "authorization": {"remote_dispatch": False, "push": False,
                                                              "merge": False, "release": False,
                                                              "live_user_runtime_write": False},
                                            "required_checks": ["code-gate"]}), encoding="utf-8")
            out_dir = Path(tmp) / "ev"
            with mock.patch.object(goal_gate, "run", side_effect=local_only_run), \
                 mock.patch.object(goal_gate, "resolve_remote",
                                   return_value=("UNKNOWN", {"reason": "smoke_offline_stub"})):
                code = goal_gate.main(["plan", "--contract", str(contract), "--base", "HEAD",
                                       "--repo", str(ROOT), "--out", str(out_dir)])
            self.assertEqual(code, 0)
            payload = json.loads((out_dir / "plan.json").read_text(encoding="utf-8"))
            self.assertEqual(payload["schema"], goal_gate.PLAN_SCHEMA)
            self.assertEqual(payload["candidate"]["commit"], goal_gate.rev_parse(ROOT, "HEAD"))
            self.assertEqual(payload["remote"]["requirement"], "UNKNOWN")
            self.assertIn(payload["risk_level"], goal_gate.RISK_LEVELS, "计划风险落在 L0–L4")
            for key in ("source_closure_hash", "test_hash", "fixture_hash", "contract_hash",
                        "environment_hash", "build_closure_hash", "tool_policy_hash"):
                self.assertRegex(payload["input_key"][key], r"^[a-f0-9]{64}$", key)


if __name__ == "__main__":
    unittest.main()
