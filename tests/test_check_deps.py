# -*- coding: utf-8 -*-
"""scripts/check_deps.py 的行为测试：四种取用方式、每条保守判定、辅助递归与真实仓库冒烟。

夹具全部用临时目录自造（分片、产物、helper 替身），不依赖真实仓库内容做断言；
仅冒烟用例读真实仓库，只断言「能跑完、每个 fam_overlay 选中的测试都有归类、
whole 数量在合理区间」并打印分布。
"""
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

check_deps = load_module("check_deps_under_test", ROOT / "scripts" / "check_deps.py")

PART_A = "// alpha\nALPHA_ANCHOR_START\nalpha body\nALPHA_ANCHOR_END\n"
PART_B = "// beta\nBETA_ANCHOR_START\nbeta body\nBETA_ANCHOR_END\n"
PART_C = "// gamma\nGAMMA_ANCHOR_START\ngamma body\nGAMMA_ANCHOR_END\n"

HELPER_STUB = (
    "'use strict';\n"
    "const NAMED_SLICES = {\n"
    "  alphaSlice: ['ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END'],\n"
    "  missingAnchors: ['NOPE_START_X', 'NOPE_END_X'],\n"
    "  spanWithEnd: ['ALPHA_ANCHOR_START', 'GAMMA_ANCHOR_END', { includeEnd: true }],\n"
    "};\n"
    "const INJECT_SLICES = { someInject: ['INJ_A', 'INJ_B'] };\n"
    "function readOverlaySource() {}\n"
    "function readInjectSource() {}\n"
    "function readOverlayPart() {}\n"
    "function sliceOverlay() {}\n"
    "function sliceInject() {}\n"
    "function getNamedSlice() {}\n"
    "function getInjectSlice() {}\n"
    "module.exports = { readOverlaySource, readInjectSource, readOverlayPart, sliceOverlay,\n"
    "  sliceInject, getNamedSlice, getInjectSlice, NAMED_SLICES, INJECT_SLICES,\n"
    "  OVERLAY_PATH: 'overlay.js', SRC_DIR: 'src/overlay', INJECT_PATH: 'inject-main.cjs', ROOT: '.' };\n"
)

DESTRUCT_IMPORT = "const { sliceOverlay, getNamedSlice, readOverlayPart, readOverlaySource,\n" \
    "  readInjectSource, sliceInject, getInjectSlice } = require('./helpers/overlay-extract.cjs');\n"


class CheckDepsFixtureTests(unittest.TestCase):
    """临时仓库上的逐条保守判定测试。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        self._write_overlay_skeleton()

    def _write_overlay_skeleton(self):
        # type: () -> None
        (self.root / "src" / "overlay").mkdir(parents=True)
        (self.root / "tests" / "helpers").mkdir(parents=True)
        parts = {"00-alpha.js": PART_A, "05-beta.js": PART_B, "12-gamma.js": PART_C}
        for name, text in parts.items():
            (self.root / "src" / "overlay" / name).write_text(text, encoding="utf-8")
        (self.root / "overlay.js").write_text(PART_A + PART_B + PART_C, encoding="utf-8")
        (self.root / "tests" / "helpers" / "overlay-extract.cjs").write_text(
            HELPER_STUB, encoding="utf-8")

    def _write_test(self, name, body, helpers=None):
        # type: (str, str, object) -> str
        rel = "tests/" + name
        (self.root / "tests" / name).write_text(body, encoding="utf-8")
        for helper_rel, text in (helpers or {}).items():
            p = self.root / helper_rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(text, encoding="utf-8")
        return rel

    def _usage(self, name, body, helpers=None):
        # type: (str, str, object) -> object
        rel = self._write_test(name, body, helpers)
        usage = check_deps.overlay_part_usage(self.root, [rel])
        self.assertIn(rel, usage)
        return usage[rel]

    # ---- 整份读取（whole）----

    def test_read_overlay_source_default_is_whole(self):
        info = self._usage("a.test.cjs", DESTRUCT_IMPORT + "const s = readOverlaySource();\n")
        self.assertEqual(info["mode"], "whole")
        self.assertEqual(info["parts"], [])

    def test_read_overlay_source_explicit_is_whole(self):
        info = self._usage("a.test.cjs", DESTRUCT_IMPORT + "const s = readOverlaySource('overlay.js');\n")
        self.assertEqual(info["mode"], "whole")

    def test_overlay_js_literal_is_whole(self):
        body = (
            "const fs = require('node:fs');\n"
            "const path = require('node:path');\n"
            "const src = fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8');\n"
        )
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    def test_read_overlay_part_dynamic_arg_is_whole(self):
        body = DESTRUCT_IMPORT + "const p = '05-beta.js';\nconst s = readOverlayPart(p);\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    def test_readdir_enum_is_whole(self):
        body = (
            "const fs = require('node:fs');\n"
            "const path = require('node:path');\n"
            "const files = fs.readdirSync(path.join(__dirname, '..', 'src', 'overlay')).sort();\n"
        )
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    def test_imported_src_dir_identifier_is_whole(self):
        body = (
            "const { SRC_DIR } = require('./helpers/overlay-extract.cjs');\n"
            "const fs = require('node:fs');\n"
            "const names = fs.readdirSync(SRC_DIR);\n"
        )
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    def test_imported_overlay_path_identifier_is_whole(self):
        body = (
            "const { OVERLAY_PATH } = require('./helpers/overlay-extract.cjs');\n"
            "const fs = require('node:fs');\n"
            "const src = fs.readFileSync(OVERLAY_PATH, 'utf8');\n"
        )
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    def test_missing_end_anchor_is_whole(self):
        body = DESTRUCT_IMPORT + "const s = sliceOverlay('ALPHA_ANCHOR_START', 'NOT_THERE_X');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    def test_missing_start_anchor_is_whole(self):
        body = DESTRUCT_IMPORT + "const s = sliceOverlay('NOPE_START_X', 'ALPHA_ANCHOR_END');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    def test_unknown_named_slice_is_whole(self):
        body = DESTRUCT_IMPORT + "const s = getNamedSlice('noSuchSlice');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    def test_named_slice_with_missing_anchors_is_whole(self):
        body = DESTRUCT_IMPORT + "const s = getNamedSlice('missingAnchors');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    # ---- 按锚点切（parts）----

    def test_slice_overlay_single_part(self):
        body = DESTRUCT_IMPORT + "const s = sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n"
        info = self._usage("a.test.cjs", body)
        self.assertEqual(info["mode"], "parts")
        self.assertEqual(info["parts"], ["00-alpha.js"])

    def test_slice_overlay_spanning_parts(self):
        body = DESTRUCT_IMPORT + "const s = sliceOverlay('ALPHA_ANCHOR_START', 'BETA_ANCHOR_END');\n"
        info = self._usage("a.test.cjs", body)
        self.assertEqual(info["parts"], ["00-alpha.js", "05-beta.js"])

    def test_named_slice_parts(self):
        body = DESTRUCT_IMPORT + "const s = getNamedSlice('alphaSlice');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["parts"], ["00-alpha.js"])

    def test_named_slice_include_end_extends_span(self):
        body = DESTRUCT_IMPORT + "const s = getNamedSlice('spanWithEnd');\n"
        info = self._usage("a.test.cjs", body)
        # 区间从 00 的起始锚点到 12 的结束锚点（includeEnd 只多含端头几个字符），物理覆盖三个分片
        self.assertEqual(info["parts"], ["00-alpha.js", "05-beta.js", "12-gamma.js"])

    def test_read_overlay_part_literal(self):
        body = DESTRUCT_IMPORT + "const s = readOverlayPart('05-beta.js');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["parts"], ["05-beta.js"])

    def test_read_overlay_source_part_literal(self):
        body = DESTRUCT_IMPORT + "const s = readOverlaySource('src/overlay/05-beta.js');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["parts"], ["05-beta.js"])

    def test_readfile_literal_part_path(self):
        body = (
            "const fs = require('node:fs');\n"
            "const path = require('node:path');\n"
            "const src = fs.readFileSync(path.join(__dirname, '../src/overlay/05-beta.js'), 'utf8');\n"
        )
        self.assertEqual(self._usage("a.test.cjs", body)["parts"], ["05-beta.js"])

    def test_slice_overlay_with_part_file_opt(self):
        body = (DESTRUCT_IMPORT +
                "const s = sliceOverlay('GAMMA_ANCHOR_START', 'GAMMA_ANCHOR_END',"
                " { file: 'src/overlay/12-gamma.js' });\n")
        self.assertEqual(self._usage("a.test.cjs", body)["parts"], ["12-gamma.js"])

    def test_slice_overlay_part_file_opt_missing_anchor_is_whole(self):
        body = (DESTRUCT_IMPORT +
                "const s = sliceOverlay('GAMMA_ANCHOR_START', 'NOT_THERE_X',"
                " { file: 'src/overlay/12-gamma.js' });\n")
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    # ---- inject 只算 inject，不算浮层分片依赖（none）----

    def test_inject_only_usages_are_none(self):
        body = (DESTRUCT_IMPORT +
                "sliceInject('INJ_A', 'INJ_B');\n"
                "getInjectSlice('someInject');\n"
                "readInjectSource();\n"
                "sliceOverlay('INJ_A', 'INJ_B', { file: 'inject-main.cjs' });\n"
                "readOverlaySource('inject-main.cjs');\n")
        info = self._usage("a.test.cjs", body)
        self.assertEqual(info["mode"], "none")
        self.assertEqual(info["parts"], [])

    def test_no_overlay_usage_is_none(self):
        body = "const assert = require('node:assert/strict');\nassert.ok(true);\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "none")

    # ---- 保守判定：动态 / 别名 / 认不出 → unknown ----

    def test_dynamic_anchor_is_unknown(self):
        body = DESTRUCT_IMPORT + "const a = 'ALPHA_ANCHOR_START';\nconst s = sliceOverlay(a, 'ALPHA_ANCHOR_END');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_template_anchor_is_unknown(self):
        body = DESTRUCT_IMPORT + "const s = sliceOverlay(`ALPHA_${'X'}`, 'ALPHA_ANCHOR_END');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_alias_assignment_is_unknown(self):
        body = DESTRUCT_IMPORT + "const so = sliceOverlay;\nso('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_rename_destructure_is_unknown(self):
        body = ("const { sliceOverlay: so } = require('./helpers/overlay-extract.cjs');\n"
                "so('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n")
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_value_passed_usage_is_unknown(self):
        body = DESTRUCT_IMPORT + "const other = { sliceOverlay };\nother.sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_dynamic_file_opt_is_unknown(self):
        body = DESTRUCT_IMPORT + "const f = 'inject-' + 'main.cjs';\nconst s = sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END', { file: f });\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_dynamic_getnamedslice_is_unknown(self):
        body = DESTRUCT_IMPORT + "const n = 'alphaSlice';\nconst s = getNamedSlice(n);\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_expression_require_is_unknown(self):
        body = ("const { sliceOverlay } = require(path.join(__dirname, 'helpers', 'overlay-extract.cjs'));\n"
                "const s = sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n")
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_missing_helper_require_is_unknown(self):
        body = DESTRUCT_IMPORT + "require('./helpers/ghost.cjs');\n" \
            "const s = sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_helper_object_known_member_call_is_parts(self):
        body = ("const h = require('./helpers/overlay-extract.cjs');\n"
                "const s = h.sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n")
        self.assertEqual(self._usage("a.test.cjs", body)["parts"], ["00-alpha.js"])

    def test_helper_object_unknown_member_is_unknown(self):
        body = ("const h = require('./helpers/overlay-extract.cjs');\n"
                "h.customThing();\n")
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_whole_dominates_parts(self):
        body = (DESTRUCT_IMPORT +
                "const s = sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n"
                "const t = readOverlaySource();\n")
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    def test_unknown_dominates_parts_but_not_whole(self):
        body = (DESTRUCT_IMPORT +
                "const a = 'ALPHA_ANCHOR_START';\n"
                "const s = sliceOverlay(a, 'ALPHA_ANCHOR_END');\n"
                "const t = readOverlaySource();\n")
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "whole")

    # ---- helpers 递归 ----

    def test_helper_recursion_parts(self):
        info = self._usage(
            "a.test.cjs",
            "const { betaSource } = require('./helpers/extra.cjs');\n",
            helpers={"tests/helpers/extra.cjs":
                     "const { sliceOverlay } = require('./overlay-extract.cjs');\n"
                     "const betaSource = sliceOverlay('BETA_ANCHOR_START', 'BETA_ANCHOR_END');\n"})
        self.assertEqual(info["parts"], ["05-beta.js"])

    def test_helper_recursion_whole(self):
        info = self._usage(
            "a.test.cjs",
            "const { s } = require('./helpers/extra.cjs');\n",
            helpers={"tests/helpers/extra.cjs":
                     "const { readOverlaySource } = require('./overlay-extract.cjs');\n"
                     "const s = readOverlaySource();\n"})
        self.assertEqual(info["mode"], "whole")

    def test_helper_require_cycle_terminates(self):
        info = self._usage(
            "a.test.cjs",
            "require('./helpers/loop-a.cjs');\n"
            "const { sliceOverlay } = require('./helpers/overlay-extract.cjs');\n"
            "sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n",
            helpers={
                "tests/helpers/loop-a.cjs":
                    "require('./loop-b.cjs');\n"
                    "require('./overlay-extract.cjs');\n",
                "tests/helpers/loop-b.cjs":
                    "require('./loop-a.cjs');\n"
                    "const { readOverlaySource } = require('./overlay-extract.cjs');\n"
                    "const s = readOverlaySource();\n",
            })
        self.assertEqual(info["mode"], "whole")

    def test_usage_of_imported_named_slices_table_is_unknown(self):
        body = ("const { NAMED_SLICES, sliceOverlay } = require('./helpers/overlay-extract.cjs');\n"
                "const s = sliceOverlay(NAMED_SLICES.alphaSlice[0], NAMED_SLICES.alphaSlice[1]);\n")
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    # ---- 环境异常 ----

    def test_missing_product_is_unknown(self):
        (self.root / "overlay.js").unlink()
        body = DESTRUCT_IMPORT + "const s = sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_drifted_product_is_unknown(self):
        (self.root / "overlay.js").write_text("drifted\n", encoding="utf-8")
        body = DESTRUCT_IMPORT + "const s = sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n"
        self.assertEqual(self._usage("a.test.cjs", body)["mode"], "unknown")

    def test_missing_test_file_is_unknown(self):
        usage = check_deps.overlay_part_usage(self.root, ["tests/nope.test.cjs"])
        self.assertEqual(usage["tests/nope.test.cjs"]["mode"], "unknown")

    def test_version_ledger_fold_matches_build_overlay(self):
        # 06 分片含多行 VERSION 台账时，边界计算要与 build_overlay.py 的折叠结果一致
        ledger = (
            "/* VERSION 台账 v1\n"
            " * line one\n"
            " * line two\n"
            " */\n"
            "var VERSION = \"v9\";\n"
        )
        (self.root / "src" / "overlay" / "06-mid.js").write_text(ledger, encoding="utf-8")
        (self.root / "src" / "overlay" / "12-gamma.js").write_text(PART_C, encoding="utf-8")
        # 手工折叠：与 build_overlay.py 同款（多行收敛为 VERSION 行尾同行注释）
        folded = "var VERSION = \"v9\";   //line one line two\n"
        (self.root / "overlay.js").write_text(PART_A + PART_B + folded + PART_C, encoding="utf-8")
        body = DESTRUCT_IMPORT + "const s = sliceOverlay('ALPHA_ANCHOR_START', 'BETA_ANCHOR_END');\n"
        rel = self._write_test("a.test.cjs", body)
        self.assertEqual(check_deps.overlay_part_usage(self.root, [rel])[rel]["parts"],
                         ["00-alpha.js", "05-beta.js"])
        body2 = DESTRUCT_IMPORT + "const s = sliceOverlay('BETA_ANCHOR_START', 'GAMMA_ANCHOR_END');\n"
        rel2 = self._write_test("b.test.cjs", body2)
        # 06-mid 在字典序里物理夹在 05 与 12 之间，区间自然覆盖它
        self.assertEqual(check_deps.overlay_part_usage(self.root, [rel2])[rel2]["parts"],
                         ["05-beta.js", "06-mid.js", "12-gamma.js"])

    # ---- refine_overlay_tests ----

    def _write_four_tests(self):
        a = self._write_test("ta.test.cjs", DESTRUCT_IMPORT +
                             "sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n")
        b = self._write_test("tb.test.cjs", DESTRUCT_IMPORT + "readOverlaySource();\n")
        c = self._write_test("tc.test.cjs", "assert.ok(true);\n")
        d = self._write_test("td.test.cjs", DESTRUCT_IMPORT +
                             "sliceOverlay('BETA_ANCHOR_START', 'BETA_ANCHOR_END');\n")
        return [a, b, c, d]

    def test_refine_excludes_only_disjoint_parts(self):
        # 改 00-alpha：依赖 00-alpha 的 ta 有交集保留，只依赖 05-beta 的 td 无交集被排除
        files = self._write_four_tests()
        kept, out = check_deps.refine_overlay_tests(self.root, files, ["00-alpha.js"])
        self.assertEqual(out, ["tests/td.test.cjs"])
        self.assertEqual(kept, ["tests/ta.test.cjs", "tests/tb.test.cjs", "tests/tc.test.cjs"])

    def test_refine_multi_part_change(self):
        # 改动分片与两个 parts 测试都有交集：一个都不排除
        files = self._write_four_tests()
        kept, out = check_deps.refine_overlay_tests(self.root, files, ["00-alpha.js", "05-beta.js"])
        self.assertEqual(out, [])
        self.assertEqual(kept, sorted(files))

    def test_refine_empty_change_excludes_nothing(self):
        files = self._write_four_tests()
        kept, out = check_deps.refine_overlay_tests(self.root, files, [])
        self.assertEqual((kept, out), (sorted(files), []))

    def test_refine_result_is_sorted(self):
        files = self._write_four_tests()
        kept, out = check_deps.refine_overlay_tests(self.root, list(reversed(files)), ["00-alpha.js"])
        self.assertEqual(out, ["tests/td.test.cjs"])
        self.assertEqual(kept, sorted(["tests/ta.test.cjs", "tests/tb.test.cjs", "tests/tc.test.cjs"]))

    def test_refine_multi_parts_exclude_each_disjoint_file(self):
        # 再加一个只依赖 12-gamma 的测试：改 [00-alpha, 12-gamma] 时只排除 td（05-beta）之外
        # 与改动无交集的……td 依赖 05-beta 无交集要排除，te 依赖 12-gamma 有交集保留
        e = DESTRUCT_IMPORT + "sliceOverlay('GAMMA_ANCHOR_START', 'GAMMA_ANCHOR_END');\n"
        files = self._write_four_tests()
        files.append(self._write_test("te.test.cjs", e))
        kept, out = check_deps.refine_overlay_tests(self.root, files, ["00-alpha.js", "12-gamma.js"])
        self.assertEqual(out, ["tests/td.test.cjs"])
        self.assertEqual(kept, ["tests/ta.test.cjs", "tests/tb.test.cjs", "tests/tc.test.cjs",
                                "tests/te.test.cjs"])

    def test_refine_keeps_whole_none_unknown(self):
        # whole / none / unknown 一律保留：只有 parts 且无交集的 td 被排除
        u = self._write_test("tu.test.cjs", DESTRUCT_IMPORT +
                             "const a = 'ALPHA_ANCHOR_START';\nsliceOverlay(a, 'ALPHA_ANCHOR_END');\n")
        files = self._write_four_tests()
        files.append(u)
        kept, out = check_deps.refine_overlay_tests(self.root, files, ["00-alpha.js"])
        self.assertEqual(out, ["tests/td.test.cjs"])
        for kept_file in ("tests/tb.test.cjs", "tests/tc.test.cjs", "tests/tu.test.cjs"):
            self.assertIn(kept_file, kept)


class CheckDepsRealRepoSmokeTests(unittest.TestCase):
    """真实仓库冒烟：只断言能跑完、每个 fam_overlay 选中的测试都有归类、whole 数量在合理区间。"""

    def test_real_repo_classification_smoke(self):
        rules = json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))
        fam = next(r for r in rules["rules"] if r["id"] == "fam_overlay")

        def hit(name, pattern):
            pat = "^" + ".*".join(re.escape(s) for s in pattern.split("*")) + "$"
            return re.match(pat, "tests/" + name)

        files = sorted(p.name for p in (ROOT / "tests").glob("*.test.cjs"))
        fam_files = ["tests/" + f for f in files if any(hit(f, g) for g in fam["node_patterns"])]
        self.assertGreater(len(fam_files), 150)
        usage = check_deps.overlay_part_usage(ROOT, fam_files)
        self.assertEqual(sorted(usage), sorted(fam_files))
        counts = {}
        for info in usage.values():
            self.assertIn(info["mode"], ("whole", "parts", "none", "unknown"))
            counts[info["mode"]] = counts.get(info["mode"], 0) + 1
        # 整份读取是大头（含产物字面量直读与 helper 全量），但不应吞掉全部分片级测试。
        # 上限 160→170（2026-12-17，主题按需下载）：雪物理／音频源码移到 src/theme-pack 后，直接读包源的用例按
        # 保守原则归 whole（snow-audio／snow-pile 由 parts 转 whole，另加 gate／session 两条新用例），159→163。
        # 上限 170→172（2026-12-22，DOM 性能批）：fit-model-names（含 browser）、quota-group-place、
        # enhance-history-shell-browser 四条新用例直读产物字面量，按保守原则归 whole，168→172。
        # 上限 172→176（2026-12-24，RaxBox 全面热更新 3.0）：inject-main-hot3（整份 inject-main＋监督核）、
        # overlay-ui-state-migration（整份生产 overlay.js 走 VM）两条新用例直读产物；共用内核夹具为渲染端资产加了
        # 可换点（按运行目录路径点名 overlay.js），换代压力与主题下发两条既有用例随夹具由 unknown 转 whole（都恒保留，只换类别）。
        # 上限 176→177（2026-12-29，独立压缩模型）：overlay-compact-model 一条新用例直读产物字面量，按保守原则归 whole。
        # 上限 177→181（2027-01-02，每日巡检 WDA-515）：v1.5.44 之后三条主线 PR 各自新增整份读取用例而未抬上限——
        # 4.2.4 适配（#1119）的 overlay-composer-row-collapse-browser、速度格三态（#1125）的 overlay-speed-wait-states、
        # Theme Engine 2.1（#1127）的 overlay-theme-center-w2／w3，按同一保守原则归 whole，177→181。
        self.assertGreaterEqual(counts.get("whole", 0), 60)
        self.assertLessEqual(counts.get("whole", 0), 181)
        self.assertGreater(counts.get("parts", 0), 20)
        print("\n[check_deps 真实仓库冒烟] fam_overlay={} 分布: {}".format(len(fam_files), counts))
        kept, out = check_deps.refine_overlay_tests(
            ROOT, fam_files, ["05-project-open-folder.js"])
        self.assertEqual(len(kept) + len(out), len(fam_files))
        print("[check_deps 真实仓库冒烟] 只改 05-project-open-folder.js 时排除 {} 个、保留 {} 个".format(
            len(out), len(kept)))


if __name__ == "__main__":
    unittest.main()
