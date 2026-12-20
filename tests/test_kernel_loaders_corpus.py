# -*- coding: utf-8 -*-
"""「会加载主进程内核」语料清单的契约测试（S3 按内容派生选测的地基）。

scripts/kernel_loaders_corpus.json 由 scripts/check_kernel_corpus.py 按内容派生（点名 require、切片助手、
会读内核的 helper 三类），是 impact 规则 fam_kernel_loaders 的测试清单来源：改内核时 --dev 的定向子集
按它把会加载内核的测试选进来。这里的五条测试守住：清单与派生一致（过时即红）、清单里的文件真实存在、
规则与清单同步、派生器本身对三类加载形态与 overlay-extract 例外判得对、再生成写出的两份 JSON 保持 LF 字节。
"""
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

corpus = load_module("check_kernel_corpus_under_test", ROOT / "scripts" / "check_kernel_corpus.py")


class KernelLoadersCorpusTests(unittest.TestCase):
    def test_manifest_matches_content_derivation_and_files_exist(self):
        data = json.loads((ROOT / "scripts" / "kernel_loaders_corpus.json").read_text(encoding="utf-8"))
        node, py = corpus.derive()
        self.assertEqual(data["schema_version"], 1)
        self.assertEqual(data["node"], node, "node 清单过时：跑 python3 -B scripts/check_kernel_corpus.py --write 重生成")
        self.assertEqual(data["python"], py, "python 清单过时：跑 python3 -B scripts/check_kernel_corpus.py --write 重生成")
        for rel in node + py:
            self.assertTrue((ROOT / rel).is_file(), "清单里的文件不存在：" + rel)
        self.assertGreaterEqual(len(node), 60)
        self.assertGreaterEqual(len(py), 25)

    def test_impact_rule_family_stays_in_sync_with_the_manifest(self):
        rules = json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))
        manifest = json.loads((ROOT / "scripts" / "kernel_loaders_corpus.json").read_text(encoding="utf-8"))
        fam = next((r for r in rules["rules"] if r["id"] == "fam_kernel_loaders"), None)
        self.assertIsNotNone(fam, "fam_kernel_loaders 家族被删了：改内核的定向子集会退回只选点名族")
        self.assertEqual(fam["node_patterns"], manifest["node"])
        self.assertEqual(fam["python_patterns"], manifest["python"])
        self.assertEqual(fam["source_globs"], [
            "inject-main.cjs",
            "plugins/zcode-token-usage-statusbar/inject-main.cjs",
            "main-supervisor.cjs",
            "plugins/zcode-token-usage-statusbar/main-supervisor.cjs",
        ], "本族只对内核与监督核两个冷文件负责；域文件的选测在 fam_main_domain（逐域精化待影子双算）")

    def test_derivation_classifies_the_three_loader_shapes_and_the_overlay_extract_exception(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            tests = root / "tests"
            helpers = tests / "helpers"
            helpers.mkdir(parents=True)
            (helpers / "main-runtime-fixture.cjs").write_text("// fixture reads inject-main.cjs\n", encoding="utf-8")
            (helpers / "overlay-extract.cjs").write_text("// slices overlay.js AND inject-main.cjs via sliceInject\n", encoding="utf-8")
            (tests / "test_named.py").write_text('SRC = read("inject-main.cjs")\n', encoding="utf-8")
            (tests / "test_slicer.py").write_text('x = getInjectSlice("pollPluginRequests")\n', encoding="utf-8")
            (tests / "test_helper_user.py").write_text('const f = require("./helpers/main-runtime-fixture.cjs");\n', encoding="utf-8")
            (tests / "test_overlay_slice_only.py").write_text('x = getNamedSlice("speedChip")  # overlay 专用切片器：不读内核，不算加载内核\n', encoding="utf-8")
            (tests / "test_plain.py").write_text("x = 1\n", encoding="utf-8")
            (tests / "plain.test.cjs").write_text("const x = 1;\n", encoding="utf-8")
            (tests / "slicer.test.cjs").write_text('const s = sliceInject("a", "b");\n', encoding="utf-8")
            (tests / "overlayonly.test.cjs").write_text('const s = getNamedSlice("speedChip");\n', encoding="utf-8")
            node, py = corpus.derive(root)
            self.assertEqual(py, ["tests/test_helper_user.py", "tests/test_named.py", "tests/test_slicer.py"])
            self.assertEqual(node, ["tests/slicer.test.cjs"], "只切 overlay 的不算；点名与切片助手算；helper 用户经 helper 名命中")

    def test_stale_manifest_is_reported_by_the_checker(self):
        manifest = ROOT / "scripts" / "kernel_loaders_corpus.json"
        original = manifest.read_bytes()
        data = json.loads(original.decode("utf-8"))
        doctored = dict(data, node=data["node"][:-1])   # 摘掉一项：过时自检要能如实报红
        manifest.write_bytes((json.dumps(doctored, ensure_ascii=False, indent=1) + "\n").encode("utf-8"))
        try:
            problems = corpus.check()
        finally:
            # 按原字节还原：仓库属性是 eol=lf，Path.write_text 在 Windows 会写成 CRLF，还原后工作树
            # 字节与检出不一致，check_all 据此判「检查期间工作树被修改」并作废整轮全量。
            manifest.write_bytes(original)
        self.assertTrue(any("node 清单过时" in p for p in problems), problems)
        self.assertEqual(corpus.check(), [], "还原后必须全绿（自检不得有残留状态）")
        self.assertEqual(manifest.read_bytes(), original, "还原必须逐字节一致，不留下换行符漂移")

    def test_regenerated_manifest_and_rules_keep_lf_bytes(self):
        # 每日巡检 2026-12-21：--write 曾经 Path.write_text 写盘，Windows 上把两份 JSON 写成 CRLF，重生成的
        # 工作树字节与检出（eol=lf）不一致，得手工归一。在临时根上重生成，断言写出的字节不含 \r。
        # 这条断言只在 Windows 上有牙（POSIX 上本就不翻译换行）。
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "scripts").mkdir()
            rules_path = root / "scripts" / "check_impact_rules.json"
            rules_path.write_text(json.dumps({"rules": [{"id": "fam_kernel_loaders", "node_patterns": [], "python_patterns": []}]}),
                                  encoding="utf-8")
            manifest = root / "scripts" / "kernel_loaders_corpus.json"
            # derive 的默认参数在定义期绑定了真实仓库的 ROOT：把派生也换成固定结果，用例自洽、不依赖真实 tests/
            derived = (["tests/a-kernel.test.cjs"], ["tests/test_a_kernel.py"])
            with mock.patch.object(corpus, "ROOT", root), mock.patch.object(corpus, "MANIFEST", manifest), \
                    mock.patch.object(corpus, "derive", lambda root=None: derived):
                node, py = corpus.write_manifest()
            data = json.loads(manifest.read_text(encoding="utf-8"))
            self.assertNotIn(b"\r", manifest.read_bytes(), "重生成的清单含 CR（换行被翻译成 CRLF）")
            self.assertNotIn(b"\r", rules_path.read_bytes(), "重生成的规则含 CR（换行被翻译成 CRLF）")
            self.assertEqual((node, py), derived)
            self.assertEqual((data["node"], data["python"]), derived, "清单内容就是派生结果")
            self.assertEqual(data["note"], corpus.MANIFEST_NOTE)
            fam = json.loads(rules_path.read_text(encoding="utf-8"))["rules"][0]
            self.assertEqual((fam["node_patterns"], fam["python_patterns"]), derived, "规则里的清单随重生成同步")


if __name__ == "__main__":
    unittest.main()
