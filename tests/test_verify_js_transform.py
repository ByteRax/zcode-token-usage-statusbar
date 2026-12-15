"""scripts/verify_js_transform.py 的契约用例：独立裁判必须放过「只删注释」的转换、
咬死一切静默改码（含词法器的已知歧义族），环境缺失必须 fail-closed。

背景见 scripts/js_strip_comments.py 模块注释与 tests/test_js_strip_comments.py。
这里验证的是「裁判」本身：注释域来自 vendored acorn（裁判独立重述保留策略），任何一侧
策略漂移或转换越界都会让 verify_jobs 的对应 job ok=False。
"""
import contextlib
import io
import unittest
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import load_module

ROOT = Path(__file__).resolve().parents[1]
vjt = load_module("verify_js_transform_under_test", ROOT / "scripts" / "verify_js_transform.py")
strip = vjt.load_stripper()

# 词法器可判定的反例：修复后转换应当「只删注释、字节级可重构」，裁判必须放行。
FIXED_CASES = {
    "7.2a obj.if": 'var obj = {if(){return 8;}}; var q = obj.if() / 2, m = "x/y/*z*/";',
    "7.2e opt-chain": 'var obj = {if(){return 8;}}; var q = obj?.if() / 2, m = "x/y/*z*/";',
    "7.3 for-await": (
        "(async () => {\n"
        "    let n = 0;\n"
        "    for await (const x of [1])\n"
        "        /[/*x*/]/.test(\"x\") && n++;\n"
        "    return n;\n"
        "})()"
    ),
    "tpl-nested-regex": "var t = `a${ `b${ \"c/*d*/e\" }f` }g${ /h\\/i/.source }h`; // c",
}

# 词法层不可完全判定的残余歧义族（独立审查 2026-12-15 实测）：现行词法器会误伤字符串内容、
# 语法检查放行——裁判必须在这里红（reconstruct 不匹配）。这些输入若真进产物，发版即被拦下。
RESIDUAL_CASES = {
    "7.1 brace-div": 'var q = {valueOf(){return 8;}} / 2, m = "x/y/*z*/";',
    "7.4a of": 'var of = 8; var q = of / 2, m = "x/y/*z*/";',
    "7.4b await-sloppy": 'function f(){ var await = 8; return await / 2; } var q = f(), m = "x/y/*z*/";',
    "7.4c yield-sloppy": 'var yield = 8; var q = yield / 2, m = "x/y/*z*/";',
}


def jobs_from(cases):
    return [{"label": label, "original": source, "stripped": strip(source)}
            for label, source in cases.items()]


class VerifyJsTransformTests(unittest.TestCase):
    def test_fixed_cases_pass(self):
        results = vjt.verify_jobs(jobs_from(FIXED_CASES))
        for result in results:
            with self.subTest(result["label"]):
                self.assertTrue(result["ok"], result.get("error"))
                self.assertTrue(all(result["checks"].values()), result["checks"])

    def test_residual_lexer_ambiguity_is_caught(self):
        results = vjt.verify_jobs(jobs_from(RESIDUAL_CASES))
        for result in results:
            with self.subTest(result["label"]):
                self.assertFalse(result["ok"], "已知歧义族必须被裁判咬死")
                self.assertIn("reconstruct", result.get("error", "") + str(result.get("checks")))

    def test_hand_corrupted_string_content_is_caught(self):
        # 不依赖词法器现状的手工坏产物：字符串内容 "x/y/*z*/" 被改成 "x/y "。
        original = 'var q = {valueOf(){return 8;}} / 2, m = "x/y/*z*/";'
        jobs = [{"label": "hand-corrupt", "original": original,
                 "stripped": 'var q = {valueOf(){return 8;}} / 2, m = "x/y ";'}]
        results = vjt.verify_jobs(jobs)
        self.assertFalse(results[0]["ok"])
        self.assertIn("reconstruct mismatch at byte", results[0]["error"])

    def test_legal_and_ledger_comments_keep_policy(self):
        # 保留策略以转换器文档化的四类为准（#!、//#、法律块注释、台账行）；行式 //! / // @license
        # 目前按普通行注释删除（六个产物分片实测零存量，仓库许可走 LICENSE 与 THIRD_PARTY_NOTICES.md，
        # 油猴头部不经本转换器）——策略若日后扩展，本用例与裁判的重述要同步改。
        source = (
            "//! dropped-line-A\n"
            "/*! banner keep-B */\n"
            "// @preserve dropped-C\n"
            "/* @license Apache-2.0 keep-D */\n"
            "//# sourceMappingURL=keep-E.map\n"
            "var VERSION = \"vTEST\"; //v999 keep-F ledger\n"
            "var q = 1; // drop-G\n"
        )
        self.assertTrue(vjt.verify_jobs([{"label": "legal", "original": source,
                                          "stripped": strip(source)}])[0]["ok"])
        kept = strip(source)
        for token in ("keep-B", "keep-D", "keep-E", "keep-F"):
            self.assertIn(token, kept)
        for token in ("dropped-line-A", "dropped-C", "drop-G"):
            self.assertNotIn(token, kept)

    def test_hashbang_products_verify(self):
        # acorn 把首行 #! 当行注释上报（text 不含 #! 前缀）：裁判必须保留它，与词法器同 policy。
        source = "#!/usr/bin/env node\nvar q = 1; // drop\n"
        result = vjt.verify_jobs([{"label": "hashbang", "original": source, "stripped": strip(source)}])[0]
        self.assertTrue(result["ok"], result.get("error"))
        self.assertTrue(strip(source).startswith("#!/usr/bin/env node"))

    def test_overlong_ledger_line_policy_is_mirrored(self):
        # 词法器对台账行前缀有 160 字符哨兵（超长不保留，tests/test_js_strip_comments.py 钉过）：
        # 裁判的重述必须同源，否则超长台账行的产物会被误杀。
        source = '    var VERSION = "' + "x" * 200 + '";   // ledger\n'
        result = vjt.verify_jobs([{"label": "ledger-long", "original": source, "stripped": strip(source)}])[0]
        self.assertTrue(result["ok"], result.get("error"))

    def test_ledger_prefix_judged_on_replaced_output(self):
        # 同行先有块注释再出现台账行：两边都按「已替换输出」的行前缀判定（替换物算进前缀）。
        source = '/*a*/ var VERSION = "1"; // L\n'
        result = vjt.verify_jobs([{"label": "ledger-prefix", "original": source, "stripped": strip(source)}])[0]
        self.assertTrue(result["ok"], result.get("error"))

    def test_policy_drift_fails_even_without_corruption(self):
        # 裁判独立重述保留策略：转换器若开始删法律注释（或保留更多），重构校验立刻不匹配。
        jobs = [{"label": "over-strip", "original": "/*! banner */ var a = 1;",
                 "stripped": "  var a = 1;"}]
        self.assertFalse(vjt.verify_jobs(jobs)[0]["ok"])

    def test_all_six_products_pass_verification(self):
        # §9.5：六个产物逐一验证，禁止用 overlay 的结果代替其它产物。这是转换层的产物级回归。
        jobs, results = vjt.verify_products(ROOT)
        self.assertEqual([job["label"] for job in jobs],
                         [spec[0] for spec in vjt.PRODUCT_SPECS])
        for result in results:
            with self.subTest(result["label"]):
                self.assertTrue(result["ok"], result.get("error"))

    def test_missing_node_fails_closed(self):
        with mock.patch.object(vjt.shutil, "which", return_value=None):
            with self.assertRaises(vjt.VerificationError) as ctx:
                vjt.verify_jobs(jobs_from({"tiny": "var a = 1; // c"}))
        self.assertIn("fail-closed", str(ctx.exception))

    def test_missing_judge_component_fails_closed(self):
        with mock.patch.object(vjt, "JUDGE_PATH", Path("/nonexistent/verify_js_transform.cjs")):
            with self.assertRaises(vjt.VerificationError):
                vjt.verify_jobs(jobs_from({"tiny": "var a = 1; // c"}))

    def test_cli_list(self):
        stderr, stdout = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            rc = vjt.main(["--list"])
        self.assertEqual(rc, 0)
        self.assertEqual(stdout.getvalue().strip().splitlines(),
                         [spec[0] for spec in vjt.PRODUCT_SPECS])


if __name__ == "__main__":
    unittest.main()
