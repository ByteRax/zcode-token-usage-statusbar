# -*- coding: utf-8 -*-
"""scripts/build_community_view.py 的构建契约：社区视图页由 src/community-view/NN-*.js 分片按文件名序
拼接而成，产物是沙箱 HTML 文档。钉死：同输入两次输出逐字节相同、缺分片（无分片／缺 00-head.js／
无 doctype／无 </html>）失败且不落盘、排他目录、逐分片卫生检查、临时文件后原子替换、--check 不写盘。
全部用临时目录夹具，不依赖真实的 src/community-view/。
"""
import importlib.util
import io
import os
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
TARGET = Path("plugins") / "zcode-token-usage-statusbar" / "extension-view-community.js"
HEAD = "<!doctype html>\n<html lang=\"zh-CN\">\n<head><title>t</title></head>\n<body>\n"
MID = "<script>\nconsole.log(1);\n</script>\n"
TAIL = "</body>\n</html>\n"


def _load():
    spec = importlib.util.spec_from_file_location("build_community_view_test", ROOT / "scripts" / "build_community_view.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text if isinstance(text, bytes) else text.encode("utf-8"))


class BuildCommunityViewTests(unittest.TestCase):
    def setUp(self):
        self.builder = _load()
        self.tmp = tempfile.TemporaryDirectory(prefix="community-view-build-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()

    def src(self, name="src"):
        return self.root / name

    def product(self):
        return self.root / TARGET

    def run_main(self, argv, root=None):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = self.builder.main(argv, root=root or self.root)
        return code, out.getvalue(), err.getvalue()

    # ---- 正常构建 ----
    def test_build_twice_is_byte_identical_and_matches_manual_concat(self):
        _write(self.src() / "community-view" / "00-head.js", HEAD)
        _write(self.src() / "community-view" / "50-body.js", MID)
        _write(self.src() / "community-view" / "99-tail.js", TAIL)
        first = self.run_main([])
        self.assertEqual(first[0], 0, first)
        built = self.product().read_bytes()
        second = self.run_main([])
        self.assertEqual(second[0], 0, second)
        self.assertEqual(self.product().read_bytes(), built)
        self.assertEqual(built, (HEAD + MID + TAIL).encode("utf-8"))
        self.assertIn("3 个分片", first[1])
        # 同输入在另一棵夹具树里再建一次：逐字节相同
        other = self.root / "other-root"
        _write(other / "src" / "community-view" / "00-head.js", HEAD)
        _write(other / "src" / "community-view" / "50-body.js", MID)
        _write(other / "src" / "community-view" / "99-tail.js", TAIL)
        self.assertEqual(self.run_main([], root=other)[0], 0)
        self.assertEqual((other / TARGET).read_bytes(), built)

    def test_parts_are_sorted_by_filename_not_by_write_order(self):
        base = self.src() / "community-view"
        _write(base / "99-tail.js", TAIL)
        _write(base / "00-head.js", HEAD)
        _write(base / "10-a.js", "<p>a</p>\n")
        _write(base / "20-b.js", "<p>b</p>\n")
        self.assertEqual(self.run_main([])[0], 0)
        self.assertEqual(self.product().read_bytes(), (HEAD + "<p>a</p>\n" + "<p>b</p>\n" + TAIL).encode("utf-8"))

    def test_unchanged_input_is_not_rewritten(self):
        _write(self.src() / "community-view" / "00-head.js", HEAD)
        _write(self.src() / "community-view" / "99-tail.js", TAIL)
        self.assertEqual(self.run_main([])[0], 0)
        before = self.product().stat().st_mtime_ns
        self.assertEqual(self.run_main([])[0], 0)
        self.assertEqual(self.product().stat().st_mtime_ns, before)
        self.assertEqual(self.run_main(["--check"])[0], 0)

    # ---- --check ----
    def test_check_reports_mismatch_and_never_writes(self):
        _write(self.src() / "community-view" / "00-head.js", HEAD)
        _write(self.src() / "community-view" / "99-tail.js", TAIL)
        _write(self.product(), "<!doctype html>\n<html></html>\n")
        stale = self.product().read_bytes()
        code, _out, err = self.run_main(["--check"])
        self.assertEqual(code, 1)
        self.assertIn("不一致", err)
        self.assertEqual(self.product().read_bytes(), stale, "--check 不得改写产物")

    def test_check_without_product_returns_one_and_creates_nothing(self):
        _write(self.src() / "community-view" / "00-head.js", HEAD)
        _write(self.src() / "community-view" / "99-tail.js", TAIL)
        code, _out, _err = self.run_main(["--check"])
        self.assertEqual(code, 1)
        self.assertFalse(self.product().exists())
        self.assertFalse((self.root / "plugins").exists())

    def test_unknown_argument_is_rejected(self):
        code = self.run_main(["--force"])[0]
        self.assertEqual(code, 2)
        self.assertEqual(self.run_main(["-o", "x"])[0], 2)

    # ---- 缺分片失败 ----
    def test_missing_source_dir_fails_without_creating_product(self):
        code, _out, err = self.run_main([])
        self.assertEqual(code, 1)
        self.assertIn("未找到任何视图页分片源码", err)
        self.assertFalse((self.root / "plugins").exists())

    def test_empty_source_dir_fails(self):
        (self.src() / "community-view").mkdir(parents=True)
        self.assertEqual(self.run_main([])[0], 1)

    def test_missing_required_head_fails(self):
        _write(self.src() / "community-view" / "50-body.js", MID)
        _write(self.src() / "community-view" / "99-tail.js", TAIL)
        code, _out, err = self.run_main([])
        self.assertEqual(code, 1)
        # 钉住失败原因：必须是「缺必需分片」那条报错，不能被 doctype 兜底的报错文本顶替（两段文本都含 00-head.js）
        self.assertIn("缺少必需的首个分片 00-head.js", err)
        self.assertFalse(self.product().exists())

    def test_document_without_doctype_fails(self):
        _write(self.src() / "community-view" / "00-head.js", "<html>\n")
        _write(self.src() / "community-view" / "99-tail.js", TAIL)
        code, _out, err = self.run_main([])
        self.assertEqual(code, 1)
        self.assertIn("<!doctype html>", err)

    def test_document_without_closing_html_fails(self):
        _write(self.src() / "community-view" / "00-head.js", HEAD)
        _write(self.src() / "community-view" / "99-tail.js", "</body>\n")
        code, _out, err = self.run_main([])
        self.assertEqual(code, 1)
        self.assertIn("</html>", err)
        self.assertFalse(self.product().exists())

    def test_failed_build_keeps_previous_product_intact(self):
        _write(self.src() / "community-view" / "00-head.js", HEAD)
        _write(self.src() / "community-view" / "99-tail.js", TAIL)
        self.assertEqual(self.run_main([])[0], 0)
        good = self.product().read_bytes()
        _write(self.src() / "community-view" / "99-tail.js", "</body>\n")
        self.assertEqual(self.run_main([])[0], 1)
        self.assertEqual(self.product().read_bytes(), good)

    # ---- 排他目录与逐分片卫生 ----
    def test_stray_entry_in_exclusive_dir_fails(self):
        base = self.src() / "community-view"
        _write(base / "00-head.js", HEAD)
        _write(base / "99-tail.js", TAIL)
        _write(base / "notes.txt", "x")
        code, _out, err = self.run_main([])
        self.assertEqual(code, 1)
        self.assertIn("notes.txt", err)

    def test_subdirectory_in_exclusive_dir_fails(self):
        base = self.src() / "community-view"
        _write(base / "00-head.js", HEAD)
        _write(base / "99-tail.js", TAIL)
        (base / "sub").mkdir()
        code, _out, err = self.run_main([])
        self.assertEqual(code, 1)
        self.assertIn("sub/", err)

    def test_three_digit_or_wrong_prefix_names_are_rejected(self):
        base = self.src() / "community-view"
        _write(base / "00-head.js", HEAD)
        _write(base / "99-tail.js", TAIL)
        _write(base / "100-x.js", "x\n")
        self.assertEqual(self.run_main([])[0], 1)

    def test_empty_shard_fails(self):
        base = self.src() / "community-view"
        _write(base / "00-head.js", HEAD)
        _write(base / "50-empty.js", "")
        _write(base / "99-tail.js", TAIL)
        code, _out, err = self.run_main([])
        self.assertEqual(code, 1)
        self.assertIn("50-empty.js", err)

    def test_shard_without_trailing_newline_fails(self):
        base = self.src() / "community-view"
        _write(base / "00-head.js", HEAD)
        _write(base / "50-body.js", "<p>x</p>")
        _write(base / "99-tail.js", TAIL)
        code, _out, err = self.run_main([])
        self.assertEqual(code, 1)
        self.assertIn("末尾缺换行", err)

    def test_shard_with_crlf_fails(self):
        base = self.src() / "community-view"
        _write(base / "00-head.js", HEAD)
        _write(base / "50-body.js", "<p>x</p>\r\n")
        _write(base / "99-tail.js", TAIL)
        code, _out, err = self.run_main([])
        self.assertEqual(code, 1)
        self.assertIn("CRLF", err)

    def test_non_utf8_shard_fails(self):
        base = self.src() / "community-view"
        _write(base / "00-head.js", HEAD)
        _write(base / "50-body.js", b"<p>\xff\xfe</p>\n")
        _write(base / "99-tail.js", TAIL)
        code, _out, err = self.run_main([])
        self.assertEqual(code, 1)
        self.assertIn("UTF-8", err)

    # ---- 临时文件后替换 ----
    def test_no_temp_file_left_after_success(self):
        _write(self.src() / "community-view" / "00-head.js", HEAD)
        _write(self.src() / "community-view" / "99-tail.js", TAIL)
        self.assertEqual(self.run_main([])[0], 0)
        leftovers = [p.name for p in self.product().parent.iterdir() if p.name != self.product().name]
        self.assertEqual(leftovers, [])

    def test_replace_failure_keeps_old_product_and_removes_temp_file(self):
        _write(self.src() / "community-view" / "00-head.js", HEAD)
        _write(self.src() / "community-view" / "99-tail.js", TAIL)
        _write(self.product(), "<!doctype html>\n<html>old</html>\n")
        old = self.product().read_bytes()
        real_replace = os.replace
        seen = {}

        def failing_replace(src, dst):
            seen["src"] = Path(src)
            seen["dst"] = Path(dst)
            raise OSError("disk full")

        with mock.patch.object(self.builder.os, "replace", failing_replace):
            with self.assertRaises(OSError):
                self.run_main([])
        self.assertEqual(Path(seen["dst"]), self.product(), "替换目标必须是产物自身")
        self.assertEqual(Path(seen["src"]).parent, self.product().parent, "临时文件须与产物同目录")
        self.assertNotEqual(Path(seen["src"]).name, self.product().name)
        self.assertEqual(self.product().read_bytes(), old, "替换失败时旧产物必须原样保留")
        self.assertTrue(real_replace is os.replace)
        leftovers = [p.name for p in self.product().parent.iterdir() if p.name != self.product().name]
        self.assertEqual(leftovers, [], "失败后不得残留临时文件")


if __name__ == "__main__":
    unittest.main()
