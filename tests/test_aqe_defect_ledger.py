# -*- coding: utf-8 -*-
"""缺陷账本状态机契约（QA-07/RED-04：实现者不得自签关闭；3 次修复上限；账本损坏拒绝操作；
gate-check 不许带病宣布 COMPLETE；reverify-plan 只复验失效域、保留未受影响域证据）。
序列 runner 的确定性（同 seed 同序列）在 tests/aqe-blackbox-seq.test.cjs。"""
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

ledger = load_module("aqe_defect_ledger_under_test", ROOT / "scripts" / "aqe_defect_ledger.py")


def run(tmp, *argv):
    return ledger.main(["--ledger", str(Path(tmp) / "ledger.json")] + list(argv))


class DefectLedgerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "ledger.json"
        self.evidence = Path(self.tmp.name) / "verify-shot.png"
        self.evidence.write_bytes(b"png")

    def _add(self, defect_id="AQE-D1", by="qa", severity="P2", contract_id=None, domain=None):
        argv = ["add", "--id", defect_id, "--severity", severity,
                "--scenario", "pilot: toggle preview", "--expected", "preview closes",
                "--actual", "preview stays open", "--repro", "click #toggle twice", "--by", by]
        if contract_id is not None:
            argv += ["--contract-id", contract_id]
        if domain is not None:
            argv += ["--domain", domain]
        code = run(self.tmp.name, *argv)
        self.assertEqual(code, 0)
        return code

    def _fix(self, defect_id="AQE-D1", by="impl", commit=None, root_cause=""):
        return run(self.tmp.name, "fix", "--id", defect_id, "--commit", commit or "abc1234",
                   "--regression", "tests/aqe-design-accept.test.cjs", "--root-cause", root_cause, "--by", by)

    def _verify(self, defect_id="AQE-D1", by="reviewer"):
        return run(self.tmp.name, "verify", "--id", defect_id, "--by", by, "--evidence", str(self.evidence))

    def _gate(self, *extra):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = run(self.tmp.name, "gate-check", *extra)
        return code, buf.getvalue()

    def test_open_fix_verify_happy_path(self):
        self._add()
        self.assertEqual(self._fix(root_cause="state kept stale aria"), 0)
        self.assertEqual(self._verify(by="independent-qa"), 0)
        data = json.loads(self.path.read_text(encoding="utf-8"))
        item = data["defects"][0]
        self.assertEqual((item["status"], item["verified_by"]), ("VERIFIED", "independent-qa"))
        self.assertEqual(item["verify_evidence"], str(self.evidence))

    def test_verifier_must_differ_from_reporter_and_fixer(self):
        self._add(by="qa")
        self._fix(by="impl")
        code = run(self.tmp.name, "verify", "--id", "AQE-D1", "--by", "impl", "--evidence", str(self.evidence))
        self.assertNotEqual(code, 0, "修复人自签复验必须被拒绝")
        code2 = run(self.tmp.name, "verify", "--id", "AQE-D1", "--by", "qa", "--evidence", str(self.evidence))
        self.assertNotEqual(code2, 0, "登记人自签复验同样拒绝")
        data = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(data["defects"][0]["status"], "FIXED", "被拒的复验不得改状态")

    def test_verify_requires_existing_evidence(self):
        self._add()
        self._fix()
        code = run(self.tmp.name, "verify", "--id", "AQE-D1", "--by", "reviewer", "--evidence", str(self.evidence) + ".nope")
        self.assertNotEqual(code, 0, "没有证据不复验")

    def test_max_three_evidenced_repairs(self):
        self._add()
        for i in range(3):
            self.assertEqual(self._fix(commit=f"fix{i}", root_cause=f"cause-{i}"), 0)
        code = self._fix(commit="fix3", root_cause="cause-3")
        self.assertNotEqual(code, 0, "第 4 次修复尝试拒绝（默认上限 3）")
        data = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(len(data["defects"][0]["repairs"]), 3)

    def test_same_root_cause_without_new_evidence_is_rejected(self):
        self._add()
        self.assertEqual(self._fix(root_cause="same cause"), 0)
        code = run(self.tmp.name, "fix", "--id", "AQE-D1", "--commit", "def5678",
                   "--root-cause", "same cause", "--by", "impl")
        self.assertNotEqual(code, 0, "根因没变又没新证据：不许再试一次")

    def test_fixer_cannot_block_own_fixed_defect_past_verification(self):
        # 对抗审查 2026-12-08（MAJOR）：FIXED→BLOCKED 实质是推翻修复，修复人不得自行操作绕过复验
        self._add()
        self._fix(by="impl")
        code = run(self.tmp.name, "block", "--id", "AQE-D1", "--reason", "wontfix really", "--by", "impl")
        self.assertNotEqual(code, 0, "修复人自关（block）必须被拒绝")
        data = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(data["defects"][0]["status"], "FIXED", "被拒的 block 不得改状态")
        # 他人 block 合法（独立判定）
        self.assertEqual(run(self.tmp.name, "block", "--id", "AQE-D1", "--reason", "upstream blocked",
                             "--by", "reviewer"), 0)

    def test_block_from_open_is_allowed_for_any_reporter(self):
        self._add(by="qa")
        self.assertEqual(run(self.tmp.name, "block", "--id", "AQE-D1", "--reason", "env unavailable",
                             "--by", "qa"), 0, "OPEN→BLOCKED 是申报被阻塞，不受独立性限制")

    def test_blocked_requires_reason_and_terminal_states_reject_fix(self):
        self._add()
        code = run(self.tmp.name, "block", "--id", "AQE-D1", "--reason", "upstream blocked", "--by", "qa")
        self.assertEqual(code, 0)
        self.assertNotEqual(self._fix(), 0, "终态不再接受修复")
        data = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(data["defects"][0]["status"], "BLOCKED")

    def test_corrupt_ledger_is_rejected_not_rebuilt(self):
        self._add()
        self.path.write_text("{broken", encoding="utf-8")
        self.assertEqual(run(self.tmp.name, "add", "--id", "AQE-D2", "--severity", "P1", "--scenario", "s",
                             "--expected", "e", "--actual", "a", "--repro", "r", "--by", "qa"), 2,
                         "账本损坏：操作拒绝并返回 2")
        self.assertEqual(self.path.read_text(encoding="utf-8"), "{broken", "损坏文件不被静默重建/覆盖")

    def test_duplicate_ids_rejected_and_list_filters(self):
        self._add()
        code = run(self.tmp.name, "add", "--id", "AQE-D1", "--severity", "P2", "--scenario", "s",
                   "--expected", "e", "--actual", "a", "--repro", "r", "--by", "qa")
        self.assertNotEqual(code, 0)
        self._fix()
        # list 也是一次原子写：过滤 OPEN 时该缺陷已是 FIXED，输出应为空集
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(run(self.tmp.name, "list", "--status", "OPEN"), 0)
        self.assertIn("共 0 条", buf.getvalue())


class DefectLedgerContractAndGateTests(unittest.TestCase):
    """QA-06/QA-07 增量：contract_id/domain 登记项、gate-check 闸门、reverify-plan 域 scoped 复验计划。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "ledger.json"
        self.evidence = Path(self.tmp.name) / "verify-shot.png"
        self.evidence.write_bytes(b"png")

    def _add(self, defect_id="AQE-D1", by="qa", severity="P2", contract_id=None, domain=None):
        argv = ["add", "--id", defect_id, "--severity", severity, "--scenario", "s",
                "--expected", "e", "--actual", "a", "--repro", "r", "--by", by]
        if contract_id is not None:
            argv += ["--contract-id", contract_id]
        if domain is not None:
            argv += ["--domain", domain]
        self.assertEqual(run(self.tmp.name, *argv), 0)

    def _gate(self, *extra):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = run(self.tmp.name, "gate-check", *extra)
        return code, buf.getvalue()

    def test_add_records_contract_id_and_domain_with_empty_defaults(self):
        self._add("AQE-C1", contract_id="REQ-PILOT-001", domain="settings")
        self._add("AQE-C2")
        data = json.loads(self.path.read_text(encoding="utf-8"))
        by_id = {d["id"]: d for d in data["defects"]}
        self.assertEqual(by_id["AQE-C1"]["contract_id"], "REQ-PILOT-001")
        self.assertEqual(by_id["AQE-C1"]["domain"], "settings")
        self.assertEqual(by_id["AQE-C2"]["contract_id"], "", "缺省 contract_id 为空串")
        self.assertEqual(by_id["AQE-C2"]["domain"], "")

    def test_gate_check_empty_ledger_is_gate_ok_and_missing_file_fails_closed(self):
        # 缺失账本文件拒绝放行（对抗审查 Q04 M1：fail-closed）
        code_missing, _ = self._gate()
        self.assertEqual(code_missing, 2, "不存在的账本文件不能判 GATE_OK")
        # 显式存在的空账本才允许 GATE_OK
        self.path.write_text(json.dumps({"schema": ledger.LEDGER_SCHEMA, "defects": []}), encoding="utf-8")
        code, out = self._gate()
        self.assertEqual(code, 0)
        self.assertIn("GATE_OK", out)
        # 缺 status 字段的畸形条目视为账本完整性违规（Q04 m8）
        self.path.write_text(json.dumps({"schema": ledger.LEDGER_SCHEMA, "defects": [{"id": "BAD-1"}]}), encoding="utf-8")
        code_bad, out_bad = self._gate()
        self.assertEqual(code_bad, 2)
        self.assertIn("INTEGRITY_VIOLATION", out_bad)

    def test_gate_check_blocks_open_fixed_blocked(self):
        self._add("AQE-G1", domain="settings")           # OPEN 阻塞
        code, out = self._gate()
        self.assertEqual(code, 1)
        self.assertIn("BLOCK AQE-G1", out)
        self.assertIn("GATE_BLOCKED", out)

        self.assertEqual(run(self.tmp.name, "fix", "--id", "AQE-G1", "--commit", "abc",
                             "--by", "impl"), 0)         # FIXED（自报未复验）仍阻塞
        code, out = self._gate()
        self.assertEqual(code, 1)
        self.assertIn("BLOCK AQE-G1", out)

        self.assertEqual(run(self.tmp.name, "verify", "--id", "AQE-G1", "--by", "reviewer",
                             "--evidence", str(self.evidence)), 0)
        self._add("AQE-G2", by="qa")
        self.assertEqual(run(self.tmp.name, "block", "--id", "AQE-G2", "--reason", "上游阻塞",
                             "--by", "reviewer"), 0)      # BLOCKED 也阻塞 COMPLETE
        code, out = self._gate()
        self.assertEqual(code, 1)
        self.assertIn("BLOCK AQE-G2", out)
        self.assertIn("上游阻塞", out)

    def test_gate_check_passes_only_on_independently_verified_ledger(self):
        self._add("AQE-G3")
        self.assertEqual(run(self.tmp.name, "fix", "--id", "AQE-G3", "--commit", "abc", "--by", "impl"), 0)
        self.assertEqual(run(self.tmp.name, "verify", "--id", "AQE-G3", "--by", "independent-qa",
                             "--evidence", str(self.evidence)), 0)
        code, out = self._gate()
        self.assertEqual(code, 0)
        self.assertIn("GATE_OK", out)

    def test_gate_check_tampered_self_verified_ledger_is_integrity_violation(self):
        # 手写/篡改账本：VERIFIED 但验收人 = 修复人
        self._add("AQE-T1")
        self.assertEqual(run(self.tmp.name, "fix", "--id", "AQE-T1", "--commit", "abc", "--by", "impl"), 0)
        data = json.loads(self.path.read_text(encoding="utf-8"))
        data["defects"][0].update(status="VERIFIED", verified_by="impl", verify_evidence=str(self.evidence))
        self.path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        code, out = self._gate()
        self.assertEqual(code, 2, "自签复验的 VERIFIED 记录＝账本被篡改 → INTEGRITY_VIOLATION")
        self.assertIn("INTEGRITY_VIOLATION", out)
        self.assertIn("AQE-T1", out)

        # VERIFIED 缺 verified_by 同样是完整性违规
        data["defects"][0].update(verified_by=None)
        self.path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        code, out = self._gate()
        self.assertEqual(code, 2)
        self.assertIn("AQE-T1", out)

        # 缺 verify_evidence 同罪
        data["defects"][0].update(verified_by="reviewer", verify_evidence=None)
        self.path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        self.assertEqual(self._gate()[0], 2)

    def test_gate_check_p3_deferred_requires_explicit_flag(self):
        self._add("AQE-P3", severity="P3")
        self._add("AQE-P2", severity="P2")
        code, _ = self._gate()
        self.assertEqual(code, 1, "默认 P3 一样阻塞")
        code, out = self._gate("--allow-p3-deferred")
        self.assertEqual(code, 1, "授权 P3 延期后 P2 仍然阻塞")
        self.assertIn("AQE-P2", out)
        self.assertIn("P3_DEFERRED AQE-P3", out)

        data = json.loads(self.path.read_text(encoding="utf-8"))
        data["defects"] = [d for d in data["defects"] if d["id"] == "AQE-P3"]
        self.path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        code, out = self._gate("--allow-p3-deferred")
        self.assertEqual(code, 0, "只剩授权延期的 P3 → GATE_OK")
        self.assertIn("P3_DEFERRED AQE-P3", out)

    def test_reverify_plan_scopes_to_fixed_domain_and_keeps_valid_evidence(self):
        # 两域：settings 缺陷走完修复+独立复验；statusbar 缺陷先 OPEN
        self._add("AQE-R1", domain="settings")
        self.assertEqual(run(self.tmp.name, "fix", "--id", "AQE-R1", "--commit", "abc", "--by", "impl"), 0)
        self.assertEqual(run(self.tmp.name, "verify", "--id", "AQE-R1", "--by", "reviewer",
                             "--evidence", str(self.evidence)), 0)
        self._add("AQE-R2", domain="statusbar")

        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = run(self.tmp.name, "reverify-plan", "--fixed-domain", "settings",
                       "--all-domains", "settings,statusbar")
        self.assertEqual(code, 0)
        plan = json.loads(buf.getvalue().split("\n[复验计划]")[0])
        self.assertEqual(plan["schema"], "raxbox.aqe.reverify-plan/1")
        self.assertEqual(plan["reverify"], ["settings", "statusbar"],
                         "修复域必须复验；statusbar 还有 OPEN 缺陷，其证据也不能当作已验")
        self.assertEqual(plan["preserved"], [])
        self.assertIn("settings", plan["reasons"])

        # statusbar 缺陷也走完独立复验后：只复验 settings，statusbar 证据保留（QA-06 核心）
        self.assertEqual(run(self.tmp.name, "fix", "--id", "AQE-R2", "--commit", "def", "--by", "impl"), 0)
        self.assertEqual(run(self.tmp.name, "verify", "--id", "AQE-R2", "--by", "reviewer",
                             "--evidence", str(self.evidence)), 0)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(run(self.tmp.name, "reverify-plan", "--fixed-domain", "settings",
                                 "--all-domains", "settings,statusbar"), 0)
        plan = json.loads(buf.getvalue().split("\n[复验计划]")[0])
        self.assertEqual(plan["reverify"], ["settings"])
        self.assertEqual(plan["preserved"], ["statusbar"], "未受影响域的有效证据不重跑")

    def test_reverify_plan_rejects_missing_args_and_unknown_fixed_domain(self):
        self._add("AQE-X1", domain="settings")
        self.assertNotEqual(run(self.tmp.name, "reverify-plan", "--fixed-domain", "settings"), 0,
                            "缺 --all-domains 拒绝")
        self.assertNotEqual(run(self.tmp.name, "reverify-plan", "--all-domains", "settings,statusbar"), 0,
                            "缺 --fixed-domain 拒绝")
        self.assertNotEqual(run(self.tmp.name, "reverify-plan", "--fixed-domain", "nope",
                                "--all-domains", "settings,statusbar"), 0, "fixed-domain 不在全域列表拒绝")

    def test_reverify_plan_accepts_flags_before_subcommand(self):
        self._add("AQE-Y1", domain="settings")
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = run(self.tmp.name, "--fixed-domain", "settings", "--all-domains", "settings,statusbar",
                       "reverify-plan")
        self.assertEqual(code, 0, "域参数写在子命令之前同样受理")
        plan = json.loads(buf.getvalue().split("\n[复验计划]")[0])
        self.assertEqual(plan["reverify"], ["settings"])


if __name__ == "__main__":
    unittest.main()
