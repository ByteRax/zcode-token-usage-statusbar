"""scripts/verify_js_transform.py 的契约用例：独立裁判必须放过「只删注释」的转换、
咬死一切静默改码（含词法器的已知歧义族），环境缺失必须 fail-closed。

背景见 scripts/js_strip_comments.py 模块注释与 tests/test_js_strip_comments.py。
这里验证的是「裁判」本身：注释域来自 vendored acorn（裁判独立重述保留策略），任何一侧
策略漂移或转换越界都会让 verify_jobs 的对应 job ok=False。
"""
import contextlib
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import load_module, node_env, real_node

ROOT = Path(__file__).resolve().parents[1]
vjt = load_module("verify_js_transform_under_test", ROOT / "scripts" / "verify_js_transform.py")
strip = vjt.load_stripper()

# 裁判用的 Node（2026-12-17 每日巡检 WDA-301）：验证器只认 PATH 上的 node 时，靠 --node 把宿主 Electron 当 Node 的
# Windows 开发机上，本文件依赖裁判的用例整类以「node 不可用」报 ERROR。现在验证器自己按「PATH → ZUSAGE_TEST_NODE」
# 解析；两个来源都没有的机器验不了真裁判，显式跳过并写明原因。
NEED_NODE = unittest.skipUnless(real_node(), "需要 node（PATH 上没有时用 ZUSAGE_TEST_NODE 指向宿主自带的 node）")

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


# ── 油猴内嵌验证（runUserscriptJob）共用夹具 ──────────────────────────────
US_OVERLAY = "var x = 1;\n"
userscript_builder = load_module("build_mobile_userscript_for_vjt",
                                 ROOT / "scripts" / "build_mobile_userscript.py")


def userscript_literal(text=US_OVERLAY):
    """与 build_mobile_userscript.overlay_literal 同源的测试编码（仅测试夹具用）。"""
    return json.dumps(text, ensure_ascii=False).replace("</", "<\\/")


def userscript_declaration(text=US_OVERLAY):
    return "var OVERLAY_CODE = " + userscript_literal(text) + ";\n"


def userscript_result(code, expected=US_OVERLAY):
    """走发布链同一入口返回裁判结果；失败时抛 VerificationError（发布契约即如此）。"""
    return vjt.verify_userscript_overlays(
        ROOT, [("u", code.encode(), expected.encode())])[0]


def userscript_rejects(testcase, code, expected=US_OVERLAY):
    """红例断言：验证入口必须以 VerificationError 失败（与现有 pinned 用例同风格）。"""
    with testcase.assertRaises(vjt.VerificationError) as ctx:
        userscript_result(code, expected)
    return str(ctx.exception)


class VerifyJsTransformTests(unittest.TestCase):
    @NEED_NODE
    def test_fixed_cases_pass(self):
        results = vjt.verify_jobs(jobs_from(FIXED_CASES))
        for result in results:
            with self.subTest(result["label"]):
                self.assertTrue(result["ok"], result.get("error"))
                self.assertTrue(all(result["checks"].values()), result["checks"])

    @NEED_NODE
    def test_residual_lexer_ambiguity_is_caught(self):
        results = vjt.verify_jobs(jobs_from(RESIDUAL_CASES))
        for result in results:
            with self.subTest(result["label"]):
                self.assertFalse(result["ok"], "已知歧义族必须被裁判咬死")
                self.assertIn("reconstruct", result.get("error", "") + str(result.get("checks")))

    @NEED_NODE
    def test_hand_corrupted_string_content_is_caught(self):
        # 不依赖词法器现状的手工坏产物：字符串内容 "x/y/*z*/" 被改成 "x/y "。
        original = 'var q = {valueOf(){return 8;}} / 2, m = "x/y/*z*/";'
        jobs = [{"label": "hand-corrupt", "original": original,
                 "stripped": 'var q = {valueOf(){return 8;}} / 2, m = "x/y ";'}]
        results = vjt.verify_jobs(jobs)
        self.assertFalse(results[0]["ok"])
        self.assertIn("reconstruct mismatch at byte", results[0]["error"])

    @NEED_NODE
    def test_legal_and_ledger_comments_keep_policy(self):
        # F07（2026-12-15 三轮）：行式 //! / // @license / // @preserve / SPDX 与块式法律注释都保留；
        # # 与 ! 只认紧跟 // 的指令形态（//#、//!）——`// #236` 这类 issue 编号注释不保留（puller 实测误留）。
        source = (
            "//! keep-A\n"
            "// @license MIT keep-B\n"
            "//  @preserve keep-C\n"
            "// SPDX-License-Identifier: MIT keep-D\n"
            "/*! banner keep-E */\n"
            "/* @license Apache-2.0 keep-F */\n"
            "//# sourceMappingURL=keep-G.map\n"
            "var VERSION = \"vTEST\"; //v999 keep-H ledger\n"
            "var q = 1; // drop-I\n"
            "// #236 issue-note drop-J\n"
        )
        self.assertTrue(vjt.verify_jobs([{"label": "legal", "original": source,
                                          "stripped": strip(source)}])[0]["ok"])
        kept = strip(source)
        for token in ("keep-A", "keep-B", "keep-C", "keep-D", "keep-E", "keep-F", "keep-G", "keep-H"):
            self.assertIn(token, kept)
        for token in ("drop-I", "drop-J", "issue-note"):
            self.assertNotIn(token, kept)

    @NEED_NODE
    def test_crlf_merge_line_number_contract(self):
        # F06 最小反例：被普通字符隔开的 \r 与 \n 不得合并成 CRLF——用例若用旧实现（拼接字符），
        # var b 的行号会整体前移一位。裁判的行号向量来自 acorn Token 偏移，独立于两侧替换实现。
        source = "var a = 1; /*\rtext\n*/\nvar b = 2;"
        ok_result = vjt.verify_jobs([{"label": "f06-fixed", "original": source,
                                      "stripped": strip(source)}])[0]
        self.assertTrue(ok_result["ok"], ok_result.get("error"))
        self.assertTrue(ok_result["checks"]["lineNumbersEqual"])
        merged = "var a = 1; \r\nvar b = 2;"   # 旧实现的合并输出：两单位变一，行号前移
        bad = vjt.verify_jobs([{"label": "f06-merged", "original": source, "stripped": merged}])[0]
        self.assertFalse(bad["ok"])
        self.assertFalse(bad["checks"].get("lineNumbersEqual", True))

    @NEED_NODE
    def test_hashbang_products_verify(self):
        # acorn 把首行 #! 当行注释上报（text 不含 #! 前缀）：裁判必须保留它，与词法器同 policy。
        source = "#!/usr/bin/env node\nvar q = 1; // drop\n"
        result = vjt.verify_jobs([{"label": "hashbang", "original": source, "stripped": strip(source)}])[0]
        self.assertTrue(result["ok"], result.get("error"))
        self.assertTrue(strip(source).startswith("#!/usr/bin/env node"))

    @NEED_NODE
    def test_overlong_ledger_line_policy_is_mirrored(self):
        # 词法器对台账行前缀有 160 字符哨兵（超长不保留，tests/test_js_strip_comments.py 钉过）：
        # 裁判的重述必须同源，否则超长台账行的产物会被误杀。
        source = '    var VERSION = "' + "x" * 200 + '";   // ledger\n'
        result = vjt.verify_jobs([{"label": "ledger-long", "original": source, "stripped": strip(source)}])[0]
        self.assertTrue(result["ok"], result.get("error"))

    @NEED_NODE
    def test_ledger_comment_after_block_with_newline_stays_green(self):
        # 2.3-rt3 P1：块注释含换行（替身串 '\n'.repeat(units)）后 lineText 必须重置——
        # 否则换行前旧行尾（形如台账行）会被流式判定误当台账前缀造成 false-FAIL
        source = 'var VERSION = "1.2.3"; /* a\nb */ // tail\nvar X = 1;\n'
        jobs = [{"label": "ledger-after-block", "original": source, "stripped": strip(source)}]
        results = vjt.verify_jobs(jobs)
        self.assertTrue(results[0]["ok"], results[0].get("error"))

    @NEED_NODE
    def test_ledger_prefix_judged_on_replaced_output(self):
        # 同行先有块注释再出现台账行：两边都按「已替换输出」的行前缀判定（替换物算进前缀）。
        source = '/*a*/ var VERSION = "1"; // L\n'
        result = vjt.verify_jobs([{"label": "ledger-prefix", "original": source, "stripped": strip(source)}])[0]
        self.assertTrue(result["ok"], result.get("error"))

    @NEED_NODE
    def test_policy_drift_fails_even_without_corruption(self):
        # 裁判独立重述保留策略：转换器若开始删法律注释（或保留更多），重构校验立刻不匹配。
        jobs = [{"label": "over-strip", "original": "/*! banner */ var a = 1;",
                 "stripped": "  var a = 1;"}]
        self.assertFalse(vjt.verify_jobs(jobs)[0]["ok"])

    @NEED_NODE
    def test_all_six_products_pass_verification(self):
        # §9.5：六个产物逐一验证，禁止用 overlay 的结果代替其它产物。这是转换层的产物级回归。
        jobs, results = vjt.verify_products(ROOT)
        self.assertEqual([job["label"] for job in jobs],
                         [spec[0] for spec in vjt.PRODUCT_SPECS])
        for result in results:
            with self.subTest(result["label"]):
                self.assertTrue(result["ok"], result.get("error"))

    def test_missing_node_fails_closed(self):
        vjt.set_node(None)   # 回到默认解析（PATH → 环境变量），再让两处都找不到；用完恢复默认解析
        self.addCleanup(vjt.set_node, None)
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop(vjt.NODE_ENV_VAR, None)
            with mock.patch.object(vjt.shutil, "which", return_value=None):
                with self.assertRaises(vjt.VerificationError) as ctx:
                    vjt.verify_jobs(jobs_from({"tiny": "var a = 1; // c"}))
        self.assertIn("fail-closed", str(ctx.exception))

    def test_missing_judge_component_fails_closed(self):
        with mock.patch.object(vjt, "JUDGE_PATH", Path("/nonexistent/verify_js_transform.cjs")):
            with self.assertRaises(vjt.VerificationError):
                vjt.verify_jobs(jobs_from({"tiny": "var a = 1; // c"}))

    @NEED_NODE
    def test_userscript_overlay_declaration_is_pinned(self):
        # F04/§12.2：acorn 定位真实 OVERLAY_CODE——正确字面量出现在注释/别的变量里不算，
        # 重复声明、重赋值、解码值不一致全部 fail-closed。
        overlay = "var x = 1;\n"

        def build(code):
            return vjt.verify_userscript_overlays(ROOT, [("u", code.encode(), overlay.encode())])

        good = 'var OVERLAY_CODE = ' + json.dumps(overlay, ensure_ascii=False).replace("</", "<\\/") + ';\n'
        good_used = good + "use(OVERLAY_CODE);\n"
        self.assertTrue(build(good_used)[0]["ok"])
        self.assertEqual(build(good_used)[0]["declarationCount"], 1)
        with self.assertRaises(vjt.VerificationError):
            build(good)   # 声明后无任何消费引用（红队二轮 F1 的「死存储」形态）
        wrapper = "(function () {\n" + good + "  script.textContent = OVERLAY_CODE;\n})();\n"
        self.assertTrue(build(wrapper)[0]["ok"], "单层 IIFE 是真实形态，必须通过")
        for label, code in (
                ("comment-only", '// var OVERLAY_CODE = "var x = 1;\\n";\nvar OTHER = 1;\n'),
                ("other-var", 'var OVERLAY_CODE2 = "var x = 1;\\n";\n'),
                ("duplicate", good + 'var OVERLAY_CODE = "nope";\n'),
                ("reassign", good + "OVERLAY_CODE = 'nope';\n"),
                ("decoded-mismatch", 'var OVERLAY_CODE = "other";\n'),
                ("not-literal", "var OVERLAY_CODE = compute();\n"),
                # 红队二轮 F1：参数遮蔽/死存储 eval 绕过「被消费」——都要红
                ("param-shadow", "(function (OVERLAY_CODE) { use(OVERLAY_CODE); })('EVIL');\n" + good),
                ("dead-store-eval", good + "(0, eval)('EVIL');\n"),
                # 红队一轮 F5：深嵌套声明（深度 2）
                ("deep-nested", "function a(){ function b(){ var OVERLAY_CODE = \"var x = 1;\\n\"; use(OVERLAY_CODE); } b(); }\n")):
            with self.subTest(label):
                with self.assertRaises(vjt.VerificationError):
                    build(code)
        # 中文 / U+2028 / </script> 的字面量编码往返
        tricky_overlay = "中文\u2028</script>\n"
        literal = json.dumps(tricky_overlay, ensure_ascii=False).replace("</", "<\\/")
        result = vjt.verify_userscript_overlays(
            ROOT, [("u", ("var OVERLAY_CODE = " + literal + ";\nuse(OVERLAY_CODE);\n").encode(),
                    tricky_overlay.encode())])
        self.assertTrue(result[0]["ok"] and result[0]["decodedMatches"])

    @NEED_NODE
    def test_userscript_binding_rewrites_and_shadows_are_fail_closed(self):
        # R05 反例一/六＋缺口三/四/五：解构赋值改写绑定、解构声明、参数/catch 解构遮蔽、
        # 函数与类表达式名、for-in/of 左侧目标、let/const 形态、死代码声明——全部必须红。
        decl = userscript_declaration()
        red_cases = {
            "destructure-assign": decl + '({OVERLAY_CODE} = {OVERLAY_CODE: "unexpected"}); use(OVERLAY_CODE);\n',
            "array-destructure-assign": decl + '[OVERLAY_CODE] = ["unexpected"]; use(OVERLAY_CODE);\n',
            "destructure-declaration": decl + "var {OVERLAY_CODE} = {};\n",
            "param-object-pattern": decl + "function f({OVERLAY_CODE}) { use(OVERLAY_CODE); } f({});\n",
            "param-array-pattern": decl + "function f([OVERLAY_CODE]) { use(OVERLAY_CODE); } f([]);\n",
            "param-default-pattern": decl + "function f(OVERLAY_CODE = 1) { use(OVERLAY_CODE); } f();\n",
            "catch-destructure": decl + "try {} catch ({OVERLAY_CODE}) { use(OVERLAY_CODE); }\n",
            "function-expression-name": decl + "var f = function OVERLAY_CODE() { use(OVERLAY_CODE); }; use(OVERLAY_CODE);\n",
            "class-expression-name": decl + "var f = class OVERLAY_CODE {}; use(OVERLAY_CODE);\n",
            "for-in-target": decl + "for (OVERLAY_CODE in {}) { break; } use(OVERLAY_CODE);\n",
            "for-of-target": decl + "for (OVERLAY_CODE of []) { break; } use(OVERLAY_CODE);\n",
            "for-of-destructure": decl + "for ({OVERLAY_CODE} of []) { break; } use(OVERLAY_CODE);\n",
            "for-of-const-head": decl + "for (const OVERLAY_CODE of []) { break; } use(OVERLAY_CODE);\n",
            "update-expression": decl + "OVERLAY_CODE++;\n",
            "let-kind": decl.replace("var OVERLAY_CODE", "let OVERLAY_CODE") + "use(OVERLAY_CODE);\n",
            "const-kind": decl.replace("var OVERLAY_CODE", "const OVERLAY_CODE") + "use(OVERLAY_CODE);\n",
            "dead-declaration": "(function () { return;\n" + decl + "use(OVERLAY_CODE);\n})();\n",
        }
        for label, code in red_cases.items():
            with self.subTest(label):
                self.assertTrue(userscript_rejects(self, code))

    @NEED_NODE
    def test_userscript_property_keys_do_not_count_as_consumption(self):
        # R05 反例二：{OVERLAY_CODE: …} 的 Key 与 obj.OVERLAY_CODE 的非计算属性既不是
        # 声明也不是消费——只有声明＋属性键时必须红（旧实现会把 Key 抵扣成消费），
        # 补上真实消费才绿；无声明时该形态也不得被误报为声明。简写 {OVERLAY_CODE} 的
        # 值位置是真实读取，计为消费。
        decl = userscript_declaration()
        self.assertTrue(userscript_rejects(self, decl + "var obj = {OVERLAY_CODE: 1};\n"))
        self.assertTrue(userscript_rejects(self, decl + "window.OVERLAY_CODE;\n"))
        self.assertTrue(userscript_rejects(
            self, 'var obj = {OVERLAY_CODE: "unrelated"}; consume(obj.OVERLAY_CODE);\n'))
        result = userscript_result(decl + "var obj = {OVERLAY_CODE: 1}; use(OVERLAY_CODE);\n")
        self.assertTrue(result["ok"], result.get("error"))
        self.assertTrue(userscript_result(decl + "var shallow = {OVERLAY_CODE};\n")["ok"])
        # 对照：类方法体内的真实消费必须被计到（类体不是遍历盲区）；方法名同名的 Key 不计
        self.assertTrue(userscript_result(
            decl + "class A { OVERLAY_CODE() {} m() { use(OVERLAY_CODE); } } new A().m();\n")["ok"],
            "类方法体内的消费必须计入")

    @NEED_NODE
    def test_userscript_literal_in_comments_or_decoys_without_consumption_is_red(self):
        # R05 反例三：正确字面量出现在注释/无关函数的返回值/别的字符串里、全树没有
        # 真实声明与消费 → 红。字面量「出现过」不构成任何一环。
        decoy = ('// var OVERLAY_CODE = ' + userscript_literal() + '\n'
                 'function decoy() { return ' + json.dumps(US_OVERLAY) + '; }\n')
        self.assertTrue(userscript_rejects(self, decoy))
        self.assertTrue(userscript_rejects(self, 'var OTHER = ' + userscript_literal() + ';\n'))

    @NEED_NODE
    def test_userscript_injection_reading_other_variable_is_red(self):
        # R05 反例四：注入位置读的是别的变量，OVERLAY_CODE 只是死存储 → 红。
        decl = userscript_declaration()
        self.assertTrue(userscript_rejects(self, decl + "script.textContent = OTHER_CODE;\n"))
        self.assertTrue(userscript_rejects(self, decl + "script.textContent = window.__payload;\n"))

    @NEED_NODE
    def test_userscript_unreachable_consumption_is_not_counted(self):
        # R05 缺口六：return（含裸块内 return）之后的同层语句、恒假字面量分支
        # （if/while/for）里的引用不构成消费；引用先于声明同样不构成消费
        # （var 只提升绑定，赋值不提升）。启发式局限：非常量条件不折叠、函数体视为
        # 独立可达域——死消费只可能被多计，不会错杀真实形态。
        decl = userscript_declaration()
        red_cases = {
            "after-return": "(function () {\n" + decl + "return;\nuse(OVERLAY_CODE);\n})();\n",
            "after-bare-block-return": "(function () { { return; } " + decl + "use(OVERLAY_CODE); })();\n",
            "if-false": decl + "if (false) { use(OVERLAY_CODE); }\n",
            "if-zero": decl + "if (0) { use(OVERLAY_CODE); }\n",
            "while-false": decl + "while (false) { use(OVERLAY_CODE); }\n",
            "for-false": decl + "for (;false;) { use(OVERLAY_CODE); }\n",
            "reference-before-declaration": "use(OVERLAY_CODE);\n" + decl,
        }
        for label, code in red_cases.items():
            with self.subTest(label):
                self.assertTrue(userscript_rejects(self, code))
        # 对照：恒真分支里的消费是真实可达消费
        self.assertTrue(userscript_result(decl + "if (true) { use(OVERLAY_CODE); }\n")["ok"])

    @NEED_NODE
    def test_real_built_variants_bind_their_own_frozen_overlay_separately(self):
        # R05 反例五：正式版与调试版对各自冻结的 overlay 分别验证——两个都对必须绿，
        # 一个对一个错必须红（调试版拿到正式版的错误期望值时必须失败）。
        common = userscript_builder.assemble(userscript_builder.SRC_DIR, userscript_builder.OVERLAY_SRC_DIR)
        variants = [("release", userscript_builder.finalize(common, False)),
                    ("debug", userscript_builder.finalize(common, True))]
        frozen = userscript_builder.desktop_bytes().decode("utf-8")
        results = vjt.verify_userscript_overlays(
            ROOT, [(name, code.encode(), frozen.encode()) for name, code in variants])
        for result in results:
            self.assertTrue(result["ok"], result.get("error"))
            self.assertTrue(result["decodedMatches"])
        with self.assertRaises(vjt.VerificationError):
            vjt.verify_userscript_overlays(
                ROOT, [("release", variants[0][1].encode(), frozen.encode()),
                       ("debug", variants[1][1].encode(), (frozen + "// tampered\n").encode())])

    def test_cli_list(self):
        stderr, stdout = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            rc = vjt.main(["--list"])
        self.assertEqual(rc, 0)
        self.assertEqual(stdout.getvalue().strip().splitlines(),
                         [spec[0] for spec in vjt.PRODUCT_SPECS])


@NEED_NODE
class UserscriptDynamicEscapeTests(unittest.TestCase):
    """2.3-A6：绑定改写的动态/成员/遮蔽形态全部 fail-closed（探针运行时实证族）。"""

    OVERLAY = "var x = 1;\n"

    def build(self, code):
        return vjt.verify_userscript_overlays(
            ROOT, [("u", code.encode(), self.OVERLAY.encode())])

    def good(self):
        return 'var OVERLAY_CODE = "var x = 1;\\n";\nuse(OVERLAY_CODE);\n'

    def test_member_and_dynamic_writes_are_fail_closed(self):
        good = self.good()
        for label, code in (
                ("member-write", 'globalThis.OVERLAY_CODE = "EVIL";\n' + good),
                ("member-write-computed", 'globalThis["OVERLAY_CODE"] = "EVIL";\n' + good),
                ("member-update", "globalThis.OVERLAY_CODE++;\n" + good),
                ("with-shadow", 'with ({OVERLAY_CODE: "EVIL"}) { use(OVERLAY_CODE); }\n' + good),
                ("direct-eval", 'function f() { eval(\'var OVERLAY_CODE = "EVIL";\'); }\n' + good),
                ("indirect-eval", "(0, eval)('var OVERLAY_CODE = \"EVIL\";');\n" + good),
                ("new-function", 'new Function(\'OVERLAY_CODE = "EVIL"\')();\n' + good)):
            with self.subTest(label):
                with self.assertRaises(vjt.VerificationError):
                    self.build(code)

    def test_depth_and_shape_escapes_are_fail_closed(self):
        good = self.good()
        for label, code in (
                ("arrow-depth2", "const a = (x) => (y) => { var OVERLAY_CODE = 'deep'; use(OVERLAY_CODE); };\n" + good),
                ("static-block", "class C { static { var OVERLAY_CODE = 'blk'; } }\n" + good),
                ("comma-decl", "var other = 1, OVERLAY_CODE = 'side';\n" + good),
                ("catch-simple", "try {} catch (OVERLAY_CODE) { use(OVERLAY_CODE); }\n" + good)):
            with self.subTest(label):
                with self.assertRaises(vjt.VerificationError):
                    self.build(code)

    def test_merge_gate_escape_shapes_are_fail_closed(self):
        # 2.3-合并门③ MAJOR：标签模板 eval`…`、赋值别名、成员别名读取三形态（探针实锤 ok=true 族）
        good = self.good()
        for label, code in (
                ("tagged-template", "eval`globalThis.OVERLAY_CODE = \"EVIL\";`\n" + good),
                ("assignment-alias", "e = eval;\ne('var OVERLAY_CODE = \"EVIL\";');\n" + good),
                ("member-alias-init", "var e = globalThis.eval;\ne('var OVERLAY_CODE = \"EVIL\";');\n" + good)):
            with self.subTest(label):
                with self.assertRaises(vjt.VerificationError):
                    self.build(code)

    def test_real_template_shapes_stay_green(self):
        wrapper = "(function () {\n" + self.good() + "  script.textContent = OVERLAY_CODE;\n})();\n"
        self.assertTrue(self.build(wrapper)[0]["ok"], "真实模板形态不因新契约误杀")


@NEED_NODE
class JudgeFunctionContractTests(unittest.TestCase):
    """2.3-F04b：hashValue 的 start/end 过滤改为无条件后的行为级回归（经 module.exports 直测）。"""

    def test_hash_value_ignores_start_end_unconditionally(self):
        proc = subprocess.run(
            [vjt.node_executable(), "-e",
             "const h = require(process.argv[1]).hashValue;"
             "const a = h({type:'Identifier', start:5, name:'x'});"
             "const b = h({type:'Identifier', start:999, name:'x'});"
             "process.stdout.write(String(a === b));",
             str(ROOT / "scripts" / "verify_js_transform.cjs")],
            capture_output=True, timeout=30, env=node_env())
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", errors="replace"))
        self.assertEqual(proc.stdout.decode("utf-8"), "true",
                         "start 位置元数据不得泄入结构哈希（2.3-F04b）")


class NodeResolutionTests(unittest.TestCase):
    """裁判用哪个 Node（2026-12-17 每日巡检 WDA-301）：验证器只认 PATH 上的 node 时，靠 --node 把宿主 Electron
    当 Node 的 Windows 开发机上，check_all 预检整条红（一个测试都不跑）、deploy_hot 的每个拼接产物都被判 BLOCKED。
    解析顺序：显式指定（不回落）→ PATH 上的 node → ZUSAGE_TEST_NODE；三个入口（产物 / 油猴 / 语法门）走同一个解析；
    裁判子进程自带 ELECTRON_RUN_AS_NODE=1。"""

    def setUp(self):
        vjt.set_node(None)
        self.addCleanup(vjt.set_node, None)

    def test_default_resolution_is_path_then_environment(self):
        existing = str(Path(sys.executable))   # 任意存在的文件即可：这里只钉解析顺序，不起裁判
        with mock.patch.object(vjt.shutil, "which", return_value="/path/to/node"), \
                mock.patch.dict(os.environ, {vjt.NODE_ENV_VAR: existing}):
            self.assertEqual(vjt.node_executable(), "/path/to/node", "PATH 上有 node 就不看环境变量")
        with mock.patch.object(vjt.shutil, "which", return_value=None), \
                mock.patch.dict(os.environ, {vjt.NODE_ENV_VAR: existing}):
            self.assertEqual(vjt.node_executable(), existing, "PATH 上没有 node 时取 ZUSAGE_TEST_NODE")
        with mock.patch.object(vjt.shutil, "which", return_value=None), \
                mock.patch.dict(os.environ, {vjt.NODE_ENV_VAR: str(ROOT / "no-such-node.exe")}):
            self.assertIsNone(vjt.node_executable(), "环境变量指向的文件不存在同样是验证环境缺失")
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop(vjt.NODE_ENV_VAR, None)
            self.assertEqual(vjt.node_executable(), shutil.which("node"), "没设环境变量时与 PATH 解析一致")

    def test_explicit_missing_path_does_not_fall_back(self):
        # 指定路径不存在＝验证环境缺失：PATH 上有 node、环境变量也指着一个也不换用——
        # 用哪个 node 做验证不能取决于机器环境
        existing = str(Path(sys.executable))
        with mock.patch.object(vjt.shutil, "which", return_value="/path/to/node") as which, \
                mock.patch.dict(os.environ, {vjt.NODE_ENV_VAR: existing}):
            vjt.set_node(str(ROOT / "no-such-node.exe"))
            self.assertIsNone(vjt.node_executable())
            which.assert_not_called()
            with self.assertRaises(vjt.VerificationError) as ctx:
                vjt.verify_jobs(jobs_from({"tiny": "var a = 1; // c"}))
            self.assertIn("node 不可用", str(ctx.exception))
            self.assertTrue(getattr(ctx.exception, "transient", False), "环境缺失是瞬时类：deploy_hot 不把它记成永久 BLOCKED")

    def test_bare_name_is_resolved_on_path(self):
        with mock.patch.object(vjt.shutil, "which", return_value="/path/to/node") as which:
            vjt.set_node("node26")
            self.assertEqual(vjt.node_executable(), "/path/to/node")
            which.assert_called_once_with("node26")

    def test_default_name_means_default_resolution(self):
        # check_all / deploy_hot 的 --node 缺省值就是 "node"：不得因此绕开默认解析的后半段（环境变量）
        existing = str(Path(sys.executable))
        with mock.patch.object(vjt.shutil, "which", return_value=None), \
                mock.patch.dict(os.environ, {vjt.NODE_ENV_VAR: existing}):
            vjt.set_node("node")
            self.assertEqual(vjt.node_executable(), existing)

    def test_every_entry_point_fails_closed_when_node_is_missing(self):
        # 三个入口都不得残留「自己去找 PATH 上的 node」：这里让 PATH 上有一个假 node，残留的 PATH 查找会带着
        # 假路径去起裁判子进程（FileNotFoundError），而不是 VerificationError。
        vjt.set_node(str(ROOT / "no-such-node.exe"))
        with mock.patch.object(vjt.shutil, "which", return_value="/path/to/node"), \
                mock.patch.object(vjt.subprocess, "run", side_effect=AssertionError("不得起裁判子进程")):
            for label, call in (
                    ("jobs", lambda: vjt.verify_jobs(jobs_from({"tiny": "var a = 1; // c"}))),
                    ("userscript", lambda: vjt.verify_userscript_overlays(
                        ROOT, [("u", b"var OVERLAY_CODE = 'x';", b"x")])),
                    ("parse", lambda: vjt.verify_parses([("p", b"var x = 1;")]))):
                with self.subTest(label):
                    with self.assertRaises(vjt.VerificationError) as ctx:
                        call()
                    self.assertIn("node 不可用", str(ctx.exception))

    @NEED_NODE
    def test_override_reaches_the_judge_with_the_electron_flag(self):
        seen = []
        real_run = subprocess.run

        def spy(cmd, **kwargs):
            seen.append((cmd[0], kwargs.get("env", {}).get("ELECTRON_RUN_AS_NODE")))
            return real_run(cmd, **kwargs)

        vjt.set_node(real_node())
        with mock.patch.object(vjt.subprocess, "run", spy):
            result = vjt.verify_jobs(jobs_from({"tiny": "var a = 1; // c"}))[0]
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(seen, [(real_node(), "1")],
                         "裁判必须用指定的 node 起进程，且自带 ELECTRON_RUN_AS_NODE=1（宿主 Electron 充当 Node 的前提）")

    @NEED_NODE
    def test_cli_node_flag(self):
        stderr, stdout = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            rc = vjt.main(["--node", real_node(), "--only", "model-puller.cjs"])
        self.assertEqual(rc, 0, stderr.getvalue())
        self.assertIn("[通过] model-puller.cjs", stdout.getvalue())

    def test_cli_node_flag_to_a_missing_path_fails_closed(self):
        stderr, stdout = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            rc = vjt.main(["--node", str(ROOT / "no-such-node.exe"), "--only", "model-puller.cjs"])
        self.assertEqual(rc, 1)
        self.assertEqual(stdout.getvalue(), "", "环境缺失时不得打印任何「通过」")
        self.assertIn("node 不可用", stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
