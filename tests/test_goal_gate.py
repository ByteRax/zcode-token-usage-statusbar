# -*- coding: utf-8 -*-
"""goal_gate 薄编排层的契约：verdict 映射不美化、状态轴保守、远端只读拒认、复用判定按身份。"""
import json
import sys
import tempfile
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


class RemoteResolutionTests(unittest.TestCase):
    def test_slug_parsing_and_read_only_calls(self):
        calls = []

        def fake_run(cmd, cwd, timeout=900):
            calls.append(list(cmd))
            if "protection" in cmd[-1]:
                return 0, json.dumps({"required_status_checks": None}), ""
            raise AssertionError(cmd)

        with mock.patch.object(goal_gate, "run", side_effect=fake_run):
            req, detail = goal_gate.resolve_remote("https://github.com/ByteRax/zcode-token-usage-statusbar.git", "main")
        self.assertEqual(req, "NOT_REQUIRED")
        self.assertEqual(calls, [["gh", "api", "repos/ByteRax/zcode-token-usage-statusbar/branches/main/protection"]],
                         "只有一条只读 GET；无 dispatch/watch 形状的调用")
        self.assertEqual(detail["evidence"], "required_status_checks=null")

    def test_required_contexts_surfaced_and_failures_are_unknown(self):
        with mock.patch.object(goal_gate, "run", return_value=(0, json.dumps(
                {"required_status_checks": {"contexts": ["Tests"], "strict": True}}), "")):
            req, detail = goal_gate.resolve_remote("https://github.com/x/y", "main")
        self.assertEqual((req, detail["contexts"]), ("REQUIRED", ["Tests"]))
        with mock.patch.object(goal_gate, "run", return_value=(1, "", "403 Forbidden")):
            req2, detail2 = goal_gate.resolve_remote("https://github.com/x/y", "main")
        self.assertEqual(req2, "UNKNOWN", "读不到保护配置≠没有要求：UNKNOWN 不是 NOT_REQUIRED")
        self.assertTrue(detail2["reason"].startswith("protection_read_failed"))
        self.assertEqual(goal_gate.resolve_remote(None, "main")[0], "UNKNOWN")


class VerifyReuseTests(unittest.TestCase):
    """verify 的复用判定：同候选身份不重跑（EXEC-08）；--force 才重跑。端到端用打桩的 check_all 子进程。"""

    def _stage(self, tmp, candidate_tree="t1"):
        out_dir = Path(tmp) / "evidence"
        out_dir.mkdir(parents=True, exist_ok=True)
        plan_payload = {"schema": goal_gate.PLAN_SCHEMA, "target_ref": "refs/remotes/fork/main",
                        "remote": {"requirement": "NOT_REQUIRED"},
                        "authorization": {"merge": False, "push": False},
                        "candidate": {"commit": "c" * 40, "tree": candidate_tree, "target": "refs/remotes/fork/main",
                                      "dirty_paths": [], "content_hash": "h" * 64},
                        "input_key": {"source_closure_hash": "0" * 64}, "required_checks": ["code-gate"]}
        (out_dir / "plan.json").write_text(json.dumps(plan_payload, ensure_ascii=False), encoding="utf-8")
        return out_dir, plan_payload

    def test_second_verify_with_unchanged_candidate_reuses_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = self._stage(tmp)
            evidence = [{"schema": goal_gate.EVIDENCE_SCHEMA, "check_id": "code-gate", "kind": "code",
                         "verdict": "PASS", "observed_at": "2026-12-08T00:00:00+0800",
                         "candidate": plan_payload["candidate"], "input_key": plan_payload["input_key"],
                         "report": "gate-report.json", "report_sha256": "a" * 64, "duration_ms": 1,
                         "authority": "check_all"}]
            (out_dir / "evidence.json").write_text(json.dumps(evidence), encoding="utf-8")
            def forbidden(*_a, **_k):
                raise AssertionError("同候选身份不应重跑 gate")
            argv = ["verify", "--evidence", str(out_dir), "--repo", tmp]
            with mock.patch.object(goal_gate, "run", side_effect=forbidden), \
                 mock.patch.object(goal_gate, "candidate_identity", return_value=plan_payload["candidate"]):
                code = goal_gate.main(argv)
            self.assertEqual(code, 0)
            stored = json.loads((out_dir / "evidence.json").read_text(encoding="utf-8"))
            self.assertEqual(stored[-1]["verdict"], "REUSED_VALID")
            self.assertEqual(stored[-1]["reused_from"], "a" * 64, "REUSED_VALID 必须带来源（evidence 契约）")

    def test_same_tree_with_changed_dirty_content_must_not_reuse(self):
        # 对抗审查 2026-12-08 R1（MAJOR）：同 HEAD 下改未提交源码——tree 不变但 content_hash 变了；
        # 只比 tree 会直接复用旧 PASS、绕过 check_all 的指纹/快照链整体防护。必须真跑。
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = self._stage(tmp)
            evidence = [{"schema": goal_gate.EVIDENCE_SCHEMA, "check_id": "code-gate", "kind": "code",
                         "verdict": "PASS", "observed_at": "2026-12-08T00:00:00+0800",
                         "candidate": plan_payload["candidate"], "input_key": plan_payload["input_key"],
                         "report": "gate-report.json", "report_sha256": "a" * 64, "duration_ms": 1,
                         "authority": "check_all"}]
            (out_dir / "evidence.json").write_text(json.dumps(evidence), encoding="utf-8")
            now_identity = dict(plan_payload["candidate"], content_hash="different0" + "0" * 56,
                                dirty_paths=["scripts/new_change.py"])
            gate_report = _report()
            (out_dir / "gate-report.json").write_text(json.dumps(gate_report), encoding="utf-8")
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
            out_dir, plan_payload = self._stage(tmp, candidate_tree="t-old")
            now_identity = dict(plan_payload["candidate"], tree="t-new", content_hash="h2" * 32)
            gate_report = _report()
            report_path = out_dir / "gate-report.json"
            report_path.write_text(json.dumps(gate_report), encoding="utf-8")

            def fake_run(cmd, cwd, timeout=900):
                self.assertIn("--gate", cmd, "重跑走 check_all --gate 收口（唯一入口）")
                self.assertIn("--lock-timeout", cmd)
                return 0, "", ""

            argv = ["verify", "--evidence", str(out_dir), "--repo", tmp]
            with mock.patch.object(goal_gate, "run", side_effect=fake_run), \
                 mock.patch.object(goal_gate, "candidate_identity", return_value=now_identity), \
                 mock.patch.object(goal_gate, "sha256_file", return_value="b" * 64):
                code = goal_gate.main(argv)
            self.assertEqual(code, 0)
            stored = json.loads((out_dir / "evidence.json").read_text(encoding="utf-8"))
            self.assertEqual(len(stored), 1, "旧候选证据被替换（不混证据）")
            self.assertEqual((stored[0]["verdict"], stored[0]["candidate"]["tree"]), ("PASS", "t-new"))

    def test_failing_gate_maps_to_fail_exit_nonzero(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir, plan_payload = self._stage(tmp)
            gate_report = _report(verdict="FAILED", complete=False)
            (out_dir / "gate-report.json").write_text(json.dumps(gate_report), encoding="utf-8")
            argv = ["verify", "--evidence", str(out_dir), "--repo", tmp]
            with mock.patch.object(goal_gate, "run", return_value=(1, "", "")), \
                 mock.patch.object(goal_gate, "candidate_identity", return_value=plan_payload["candidate"]), \
                 mock.patch.object(goal_gate, "sha256_file", return_value="c" * 64):
                code = goal_gate.main(argv)
            self.assertEqual(code, 1, "失败验证退出码非零：不用管道尾状态吞掉")
            stored = json.loads((out_dir / "evidence.json").read_text(encoding="utf-8"))
            self.assertEqual(stored[0]["verdict"], "FAIL")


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
            for key in ("source_closure_hash", "test_hash", "fixture_hash", "contract_hash",
                        "environment_hash", "build_closure_hash", "tool_policy_hash"):
                self.assertRegex(payload["input_key"][key], r"^[a-f0-9]{64}$", key)


if __name__ == "__main__":
    unittest.main()
