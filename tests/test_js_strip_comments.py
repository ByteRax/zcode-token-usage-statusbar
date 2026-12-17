"""scripts/js_strip_comments.py 的契约用例：构建产物去注释只能删注释，其余字节与语义不动。

背景：overlay.js 与五个 CJS 产物在构建时去掉注释（包体 −18%）。这是按词法规则工作的扫描器，
一旦把字符串/模板/正则里的斜杠当成注释、或顺手「压缩」空白，就会静默改掉运行时代码且语法检查
发现不了。2026-12-15 review 实测过三处：多行模板字面量的行尾空格与空行被删、右括号后的正则被
当成除号后吞掉整行、`${}` 里的正则含引号导致状态错位。同日二轮审查（/goal 构建安全 2.0）复现出
更重的一族：属性调用 obj.if() 被当成控制关键字括号、for await 的控制头没接住——除号被误判成正则
起点后吞到字符串里，字符串内的注释状内容（`"x/y/*z*/"`）被当真注释删掉，语法合法、语义已变。
两类已在本文件钉回归；词法层不可完全判定的残余（`{} / 2`、上下文关键字当标识符）由
scripts/verify_js_transform.py 的独立裁判（vendored acorn）在构建链与发版 preflight 兜底，
用例见 tests/test_verify_js_transform.py。本文件要求：
1. 没有注释的输入逐字节原样返回；
2. 行号不变（空行、缩进、换行数都保留）；
3. 只保留四类带功能的注释（#!、`//#`、法律注释、VERSION 台账行）；
4. 产物能通过 node --check，且在 node 的 vm 里与原文求值结果相同（缺 node 时跳过并如实标注）。
"""
import json
import subprocess
import unittest
from pathlib import Path

from tests.helpers.py_test_support import load_module, node_env, real_node

ROOT = Path(__file__).resolve().parents[1]
strip = load_module("js_strip_comments_under_test", ROOT / "scripts" / "js_strip_comments.py").strip_js_comments

# (名称, 输入, 期望输出)。期望输出里注释位置留下的空白必须逐字符写对。
EXACT_CASES = [
    ("没有注释的输入逐字节原样返回",
     "  function f(a, b) {\n    return a / b;\n  }\n",
     "  function f(a, b) {\n    return a / b;\n  }\n"),
    ("行注释删掉，行尾空白与换行保留",
     "  a();   // 说明\n  b(); //x\n",
     "  a();   \n  b(); \n"),
    ("单行块注释换成一个空格",
     "a(); /* x */ b();\n",
     "a();   b();\n"),
    ("块注释隔开的两个记号不能粘在一起",
     "function f(){ return/* 值 */x; }\n", "function f(){ return x; }\n"),
    # F06（2026-12-15 三轮）：按行终止「序列」单位数换成等量 \n——直接拼接原字符会把被普通字符
    # 隔开的 \r 与 \n 合并成 CRLF（两单位变一），后续行号整体前移。
    ("多行块注释换成等「行终止序列」数的换行符（行号不变，含 CRLF 与 U+2028）",
     "a();\n/* l1\n l2\r\n l3\u2028 l4 */\nb();\n",
     "a();\n\n\n\n\nb();\n"),
    ("CR 与 LF 被普通字符隔开的块注释不得合并成 CRLF（行号映射契约最小反例）",
     "var a = 1; /*\rtext\n*/\nvar b = 2;",
     "var a = 1; \n\n\nvar b = 2;"),
    ("CRLF 文件的行注释",
     "a(); // c\r\nb();\r\n", "a(); \r\nb();\r\n"),
    ("字符串里的斜杠不是注释",
     "x = '// not'; y = \"/* x */\"; z = 'it\\'s // ok'; // 真注释\n",
     "x = '// not'; y = \"/* x */\"; z = 'it\\'s // ok'; \n"),
    ("正则字面量里的斜杠与星号不是注释",
     "var re = /a\\/\\//g; var r2 = /[/]/; var r3 = /a\\/\\*b/; // 真注释\n",
     "var re = /a\\/\\//g; var r2 = /[/]/; var r3 = /a\\/\\*b/; \n"),
    ("右括号后的正则：条件头的右括号允许后接正则（review 实测曾吞掉整行）",
     "if (a) /x\\//.test(s); done();\nwhile (x) /re/.test(y);\nfor (;;) /re/.test(y);\n",
     "if (a) /x\\//.test(s); done();\nwhile (x) /re/.test(y);\nfor (;;) /re/.test(y);\n"),
    ("普通右括号后是除号",
     "z = (x) / 2; f(a) / 4; (a + b) / c; // c\n",
     "z = (x) / 2; f(a) / 4; (a + b) / c; \n"),
    ("${} 里的正则含引号不会让状态错位（review 实测）",
     "var t = `${s.replace(/\"/g, \"\")}`; // 尾注释\nvar z = 1; // 另一条\n",
     "var t = `${s.replace(/\"/g, \"\")}`; \nvar z = 1; \n"),
    ("嵌套模板字面量",
     "var u = `a${ `b${ `c` }d` }e`; // c\n", "var u = `a${ `b${ `c` }d` }e`; \n"),
    ("多行模板字面量的行尾空格、空行与缩进逐字节保留（review 实测曾被删）",
     "var s = `  row one   \n\n    row two   \n`;\nuse(s); // c\n",
     "var s = `  row one   \n\n    row two   \n`;\nuse(s); \n"),
    ("属性名是关键字时其后的斜杠是除号",
     "var r = obj.return / 2; var q = a.in / 4; var w = p?.of / 8; // c\n",
     "var r = obj.return / 2; var q = a.in / 4; var w = p?.of / 8; \n"),
    ("自增自减与右方括号后是除号",
     "var a = x++ / 2; var b = y-- / 2; var c = arr[0] / 2; // c\n",
     "var a = x++ / 2; var b = y-- / 2; var c = arr[0] / 2; \n"),
    # 下面一组钉同一个陷阱：运算数之后的斜杠是除号；一旦被误判成正则，扫描会原样吞到下一个斜杠，
    # 后面字符串里的引号就让状态错位、注释漏删。所以每条的被除数后面都跟一个含斜杠的字符串。
    ("自增自减后的除号不会把后面的字符串带偏",
     'var a = x++ / 2, m = "x/y"; // c\n', 'var a = x++ / 2, m = "x/y"; \n'),
    ("字符串后的除号不会把后面的字符串带偏",
     'var n = "a" / 2, m = "x/y"; // c\n', 'var n = "a" / 2, m = "x/y"; \n'),
    ("模板结束后的除号不会把后面的字符串带偏",
     'var t = `x` / 2, m = "x/y"; // c\n', 'var t = `x` / 2, m = "x/y"; \n'),
    ("数字后的除号不会把后面的字符串带偏",
     'var n = 12 / 2, m = "x/y"; // c\n', 'var n = 12 / 2, m = "x/y"; \n'),
    ("右方括号后的除号不会把后面的字符串带偏",
     'var c = arr[0] / 2, m = "x/y"; // c\n', 'var c = arr[0] / 2, m = "x/y"; \n'),
    ("右花括号后可以是正则（含引号的字符类）",
     'function f() {} /["]/.test(s); // c\n', 'function f() {} /["]/.test(s); \n'),
    # 已知限制（独立审查 2026-12-15 实测）：右花括号不区分「表达式结束」与「语句块结束」，`{} / 2` 的除号会被
    # 当成正则起点，这一行的行尾注释漏删。误判吞进其后字符串时更重：字符串里的注释状内容会被当真注释删掉
    # （如 `{} / 2, m = "x/y/*z*/"` 把 m 改成 "x/y "），语法合法、语义已变——词法层修不掉这个族
    # （`}` 的两义性），由 scripts/verify_js_transform.py 独立裁判在构建链与发版 preflight 拦下
    # （tests/test_verify_js_transform.py 钉死「裁判必须红」）。钉住本例是为了防有人把它「修」成会删代码的样子。
    ("右花括号后的除号被当成正则起点时只漏删注释、不删代码（已知限制）",
     "var q = {} / 2; // x\nvar y = 1; // y\n", "var q = {} / 2; // x\nvar y = 1; \n"),
    ("行式法律注释与指令保留：//!、@license、@preserve、SPDX（F07）；issue 编号注释不保留",
     "//! file legal\n// @license MIT\n//  @preserve x\n// SPDX-License-Identifier: MIT\n//# sourceMappingURL=a.map\n// #236 issue note\nvar q = 1; // c\n",
     "//! file legal\n// @license MIT\n//  @preserve x\n// SPDX-License-Identifier: MIT\n//# sourceMappingURL=a.map\n\nvar q = 1; \n"),
    ("没闭合的法律注释：其后全文原样保留（宁可不删，不冒险）",
     "/*! @license MIT\nvar x = 1; // c\nvar y = 2;\n", "/*! @license MIT\nvar x = 1; // c\nvar y = 2;\n"),
    ("关键字后的正则含引号的字符类",
     'function g(){ return /["]/.test(s); } // c\n', 'function g(){ return /["]/.test(s); } \n'),
    ("while / for 条件头后的正则含引号的字符类",
     'while (x) /["]/.test(y); // c\nfor (;;) /["]/.test(z); // c\n',
     'while (x) /["]/.test(y); \nfor (;;) /["]/.test(z); \n'),
    ("台账行超过长度上限时不保留注释（上限只为挡住超长行，真实台账行不到 100 字符）",
     '    var VERSION = "' + "x" * 200 + '";   // ledger\n',
     '    var VERSION = "' + "x" * 200 + '";   \n'),
    ("关键字后的斜杠是正则",
     "var r = typeof /re/;\nswitch (x) { case /a/: break; }\nfunction f(){ return /b/; }\nvar q = x => /c/.test(x);\n// c\n",
     "var r = typeof /re/;\nswitch (x) { case /a/: break; }\nfunction f(){ return /b/; }\nvar q = x => /c/.test(x);\n\n"),
    ("VERSION 台账行的行尾注释保留",
     '    var VERSION = "v795";   // v794 old → v795 new（台账说明）\n',
     '    var VERSION = "v795";   // v794 old → v795 new（台账说明）\n'),
    ("别的行提到 VERSION 不算台账行",
     '    var VERSION_X = "1"; // c\n    other = "var VERSION = \\"9\\";"; // c\n    var VERSION = "x" + y; // c\n',
     '    var VERSION_X = "1"; \n    other = "var VERSION = \\"9\\";"; \n    var VERSION = "x" + y; \n'),
    ("#! 首行与 //# 指令保留",
     "#!/usr/bin/env node\n//# sourceMappingURL=a.js.map\nx(); // c\n",
     "#!/usr/bin/env node\n//# sourceMappingURL=a.js.map\nx(); \n"),
    ("法律注释保留",
     "/*! keep me */ x(); /* @license MIT */ y(); /* @preserve */ z(); // c\n",
     "/*! keep me */ x(); /* @license MIT */ y(); /* @preserve */ z(); \n"),
    ("自动分号插入不受影响：return 后的注释",
     "function f(){\n  return // c\n    x;\n}\nfunction g(){\n  return /* a\n  b */ x;\n}\n",
     "function f(){\n  return \n    x;\n}\nfunction g(){\n  return \n x;\n}\n"),
    ("注释是两行之间唯一的分隔时换行仍在",
     "a = b\n// c\n++c\n", "a = b\n\n++c\n"),
    ("没闭合的块注释：只保留它含的换行",
     "a(); /* never closed\nb();\n", "a(); \n\n"),
    # 2026-12-15 二轮审查修复：属性调用 obj.if() 的 if 不再被当成控制关键字括号——
    # 此前除号被误判成正则起点吞进其后字符串，字符串内注释状内容被当真注释删掉。
    ("属性调用的控制关键字同名方法后是除号",
     'var obj = {if(){return 8;}}; var q = obj.if() / 2, m = "x/y"; // c\n',
     'var obj = {if(){return 8;}}; var q = obj.if() / 2, m = "x/y"; \n'),
    ("可选链上的控制关键字同名方法后是除号",
     'var obj = {while(){return 8;}}; var q = obj?.while() / 2, m = "x/y"; // c\n',
     'var obj = {while(){return 8;}}; var q = obj?.while() / 2, m = "x/y"; \n'),
    ("for await 的控制头穿过 await：其后括号内是正则语境",
     "(async () => {\n    for await (const x of [1])\n        /[/*x*/]/.test(\"x\");\n})();\n",
     "(async () => {\n    for await (const x of [1])\n        /[/*x*/]/.test(\"x\");\n})();\n"),
    # 2.3-A1 f02/f03：私有名前缀是属性位，#if/#of 不得当控制/上下文关键字
    ("私有方法 #if() 后是除号（属性位，不是控制关键字）",
     'class B { #if(){return 1;} c(){ return this.#if() / 2, m = "x/y"; } } // c\n',
     'class B { #if(){return 1;} c(){ return this.#if() / 2, m = "x/y"; } } \n'),
    ("私有字段 #of 后是除号",
     'class A { #of = 1; m(){ return this.#of / 2, m = "x/y", n = "a/*b*/c"; } }\n',
     'class A { #of = 1; m(){ return this.#of / 2, m = "x/y", n = "a/*b*/c"; } }\n'),
    # 2.3-A1 g03：BOM 前缀不破坏 shebang 识别（行内注释照旧保留；BOM 字面量在下行行首）
    ("BOM 不破坏首行 shebang 识别",
     "﻿#!/usr/bin/env node // keep\nvar q = 1;\n",
     "﻿#!/usr/bin/env node // keep\nvar q = 1;\n"),
    # 2.3-A1 边界语料（BOM 家族 / 小写 SPDX / BigInt 分隔符；LS/PS 用 chr() 运行时构造，见文尾）
    ("文件头 BOM 逐字节保留",
     "﻿var a = 1;\n",
     "﻿var a = 1;\n"),
    ("行中 BOM（ZWNBSP）逐字节保留",
     "var a = 1; ﻿var b = 2;\n",
     "var a = 1; ﻿var b = 2;\n"),
    ("BOM 后 /*! 块法律注释保留",
     "﻿/*! keep */\nvar a = 1;\n",
     "﻿/*! keep */\nvar a = 1;\n"),
    ("小写 spdx- 前缀的行注释按 SPDX 口径保留",
     "var a = 1; // spdx-license-identifier: MIT\n",
     "var a = 1; // spdx-license-identifier: MIT\n"),
    ("数字分隔 BigInt 后的除号",
     "var q = 1_000n / 2n; // c\n",
     "var q = 1_000n / 2n; \n"),

]

# 求值对照：原文与去注释产物在 vm 里的最后一个表达式必须相同（可 JSON 化的值）。
EVAL_CASES = [
    "var a = [1, 2, 3]; /* 块 */ var s = a.map(function (x) { return x * 2; // 行\n  }); s.join(',') /* 尾 */",
    "var s = 'a//b'; var t = `x${ s /* in */ }y`; t + '|' + /a\\/b/.test('a/b') // 尾",
    "function pick(v) { if (v) /x/.test('x'); /* 条件头 */ return (v) / 2; } pick(4) + pick(9) // 尾",
    "var o = { return: 3, in: 4 }; o.return / 3 + o.in / 2 // 属性名是关键字",
    "var v = 1; v++ / 2; [10][0] / 5 // 后缀自减与下标后是除号",
    "typeof /k/ === 'object' /* 关键字后 */ ? 're' : 'no'",
    "var n = 0; for (var i = 0; i < 3; i++) { n += i; /* 多\n行 */ } n",
    "var obj = {if(){return 8;}, while(){return 4;}}; obj.if() / 2 + obj.while() / 2 // 属性调用同名方法",
]

# 对照用的 node 与验证器同一条解析（PATH 上没有时取 ZUSAGE_TEST_NODE——Windows 开发机只有宿主自带的 ZCode.exe；
# 每日巡检 2026-12-17 WDA-301/274）：此前只认 PATH，这类机器上语法与求值对照整类静默跳过
NODE = real_node()


def node_check(source):
    return subprocess.run([NODE, "--check", "-"], input=source.encode("utf-8"), capture_output=True,
                          env=node_env()).returncode == 0


def node_eval(source):
    script = (
        "const vm=require('vm');const src=require('fs').readFileSync(0,'utf8');"
        "try{const r=vm.runInNewContext(src,{});process.stdout.write(JSON.stringify(r===undefined?null:r))}"
        "catch(e){process.stdout.write('ERR:'+e.name+':'+e.message)}"
    )
    done = subprocess.run([NODE, "-e", script], input=source.encode("utf-8"), capture_output=True, env=node_env())
    return done.stdout.decode("utf-8", "replace")


class StripJsCommentsTests(unittest.TestCase):
    def test_exact_output(self):
        for name, source, expected in EXACT_CASES:
            with self.subTest(name):
                self.assertEqual(strip(source), expected)

    def test_line_count_is_preserved(self):
        import re
        term_seq = re.compile(r"\r\n|\r|\n|\u2028|\u2029")
        for name, source, _ in EXACT_CASES:
            with self.subTest(name):
                # F06 契约：行终止「序列」单位数守恒（\r 单位换成 \n，\r/\n 字符数不再各自守恒）
                self.assertEqual(len(term_seq.findall(strip(source))), len(term_seq.findall(source)))

    def test_idempotent(self):
        for name, source, _ in EXACT_CASES:
            with self.subTest(name):
                once = strip(source)
                self.assertEqual(strip(once), once, "再剥一次不应有任何变化")

    @unittest.skipIf(NODE is None, "node 不可用（PATH 上没有时用 ZUSAGE_TEST_NODE 指向宿主自带的 node）：语法与求值对照跳过")
    def test_output_is_valid_javascript(self):
        for name, source, expected in EXACT_CASES:
            # 「没闭合的块注释」「#!」两例本身不是合法脚本，只对合法输入要求产物合法
            if "没闭合" in name or "#!/" in expected:
                continue
            with self.subTest(name):
                self.assertTrue(node_check(expected), "去注释后的文本必须能通过 node --check")

    @unittest.skipIf(NODE is None, "node 不可用（PATH 上没有时用 ZUSAGE_TEST_NODE 指向宿主自带的 node）：语法与求值对照跳过")
    def test_evaluation_is_unchanged(self):
        for index, source in enumerate(EVAL_CASES):
            with self.subTest(index):
                stripped = strip(source)
                self.assertNotEqual(stripped, source, "用例本身必须含会被删掉的注释")
                self.assertEqual(node_eval(stripped), node_eval(source))



class LexerUnicodeBoundaryTests(unittest.TestCase):
    """2.3-A1：LS/PS/BOM/shebang 边界（字符运行时用 chr() 构造，避免源码字面量歧义）。"""
    LS, PS, BOM = chr(0x2028), chr(0x2029), chr(0xFEFF)

    def test_line_comment_terminated_by_ls_ps(self):
        for name, terminator in (("LS", self.LS), ("PS", self.PS)):
            with self.subTest(name):
                source = "var a = 1; // c" + terminator + "var b = 2;\n"
                self.assertEqual(strip(source),
                                 "var a = 1; " + terminator + "var b = 2;\n")

    def test_block_comment_units_and_mixed(self):
        source = "var a = 1; /*\rtext" + self.LS + "x\r\nyz" + self.PS + "*/\nvar b = 2;\n"
        self.assertEqual(strip(source), "var a = 1; " + "\n" * 5 + "var b = 2;\n")
        source = "var a = 1; /*" + self.LS + self.PS + "*/var b = 2;\n"
        self.assertEqual(strip(source), "var a = 1; " + "\n" * 2 + "var b = 2;\n")

    def test_template_keeps_bare_ls_ps(self):
        source = "var t = `a" + self.LS + "b" + self.PS + "c`;\n"
        self.assertEqual(strip(source), source)



if __name__ == "__main__":
    unittest.main()
