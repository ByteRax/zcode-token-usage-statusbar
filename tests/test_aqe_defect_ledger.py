# -*- coding: utf-8 -*-
"""缺陷账本状态机契约（QA-07/RED-04：实现者不得自签关闭；3 次修复上限；账本损坏拒绝操作）。
序列 runner 的确定性（同 seed 同序列）在 tests/aqe-blackbox-seq.test.cjs。"""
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

    def _add(self, defect_id="AQE-D1", by="qa"):
        code = run(self.tmp.name, "add", "--id", defect_id, "--severity", "P2",
                   "--scenario", "pilot: toggle preview", "--expected", "preview closes",
                   "--actual", "preview stays open", "--repro", "click #toggle twice", "--by", by)
        self.assertEqual(code, 0)

    def _fix(self, defect_id="AQE-D1", by="impl", commit=None, root_cause=""):
        return run(self.tmp.name, "fix", "--id", defect_id, "--commit", commit or "abc1234",
                   "--regression", "tests/aqe-design-accept.test.cjs", "--root-cause", root_cause, "--by", by)

    def _verify(self, defect_id="AQE-D1", by="reviewer"):
        return run(self.tmp.name, "verify", "--id", defect_id, "--by", by, "--evidence", str(self.evidence))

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
        import contextlib
        import io
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(run(self.tmp.name, "list", "--status", "OPEN"), 0)
        self.assertIn("共 0 条", buf.getvalue())


if __name__ == "__main__":
    unittest.main()
