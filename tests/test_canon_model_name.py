# -*- coding: utf-8 -*-
"""_canon_model_name 的行为保持用例与回归锁（issue #926 T1）。

函数开头的 `existing == candidate` 提前返回是纯性能改动：返回值口径的几条用例在改动前后都必须
为绿（同名原样返回、空值归一、大写优先）。正因为它不改结果，删掉它那些用例照样绿——所以另有一条
回归锁钉住「同名入参不进逐字符判定」这件事本身。
"""
import sys
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:   # 直跑本文件时 tests.helpers 也可解析
    sys.path.insert(0, str(REPO))

from tests.helpers.py_test_support import load_module

zusage = load_module("canon_model_name_zusage", REPO / "zusage.py")


def _scan_counting(name):
    """记下「逐字符大小写判定」被调过几次的 str 子类。慢路径第一步就是 existing.islower()，
    所以只数它；每次调用新建一个类，各用例的计数互不干扰。"""
    class ScanCounting(str):
        scans = 0

        def islower(self):
            type(self).scans += 1
            return super().islower()

    return ScanCounting(name)


class CanonModelNameTests(unittest.TestCase):
    def test_same_non_empty_name_returns_itself(self):
        for name in ("glm-5.3", "GLM-5.3", "Glm-5.3-FlashX", "MiniMax-M4"):
            self.assertEqual(zusage._canon_model_name(name, name), name)

    def test_both_empty_returns_empty_string(self):
        self.assertEqual(zusage._canon_model_name("", ""), "")
        self.assertEqual(zusage._canon_model_name(None, None), "")

    def test_none_and_empty_string(self):
        self.assertEqual(zusage._canon_model_name(None, ""), "")
        self.assertEqual(zusage._canon_model_name("", None), "")
        self.assertEqual(zusage._canon_model_name(None, "GLM-5.3"), "GLM-5.3")
        self.assertEqual(zusage._canon_model_name("GLM-5.3", None), "GLM-5.3")

    def test_case_only_difference_keeps_uppercase(self):
        self.assertEqual(zusage._canon_model_name("glm-5.3", "GLM-5.3"), "GLM-5.3")
        self.assertEqual(zusage._canon_model_name("GLM-5.3", "glm-5.3"), "GLM-5.3")
        # 大写字符更多者胜（两侧都不是纯小写时走计数分支）
        self.assertEqual(zusage._canon_model_name("Glm-5.3", "gLM-5.3"), "gLM-5.3")
        self.assertEqual(zusage._canon_model_name("gLM-5.3", "Glm-5.3"), "gLM-5.3")

    def test_equal_names_never_enter_the_character_scan(self):
        """回归锁：两个入参同名时直接返回，不做逐字符判定（冷帧里 20 万次调用几乎全是这一种）。"""
        same = _scan_counting("GLM-5.3")
        self.assertEqual(zusage._canon_model_name(same, "GLM-5.3"), "GLM-5.3")
        self.assertEqual(type(same).scans, 0, "两个入参同名时不该进逐字符判定")
        # 对照：只差大小写时确实要逐字符判定——计数器是活的，上一条断言不是空转
        differing = _scan_counting("glm-5.3")
        self.assertEqual(zusage._canon_model_name(differing, "GLM-5.3"), "GLM-5.3")
        self.assertGreater(type(differing).scans, 0, "对照：慢路径确实调用了 islower")


if __name__ == "__main__":
    unittest.main()
