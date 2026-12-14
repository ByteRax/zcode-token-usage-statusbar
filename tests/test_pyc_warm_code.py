# -*- coding: utf-8 -*-
"""常驻查询泵的字节码预热代码真跑一遍（issue #926 T2）。

domain-stats-pump.cjs 的 PYC_WARM_CODE 是一段拼出来的 Python 源码，主进程只把它当字符串交给解释器。
按 docs/rules/tests.md「源码匹配不算行为验证」，这里把它取出来真跑，钉住运行结果：
- -B 下照样把 .pyc 写进 __pycache__，头里的标志是 CHECKED_HASH、存的是源码内容哈希；
- 源码有语法错误、目标文件不存在时进程非零退出（泵据此记那一行失败日志，不会把失败当成功）。
PYC_WARM_TARGETS 是任务书点名的四个内核模块，名字写错会被泵的「不存在就跳过」静默吞掉，所以一并钉住。
"""
import importlib.util
import os
import re
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUMP = (ROOT / "domain-stats-pump.cjs").read_text(encoding="utf-8")

_ESCAPES = {"n": "\n", '"': '"', "\\": "\\"}


def _js_string_concat(expr):
    """把 JS 的字符串字面量拼接（"…" + "…"）解码成一段文本；出现没见过的转义或夹着别的东西就报错，不猜。"""
    leftovers = re.sub(r'"(?:[^"\\]|\\.)*"', "", expr).strip(" +;\n")
    assert leftovers == "", "PYC_WARM_CODE 不是纯字符串拼接：%r" % leftovers

    def unescape(m):
        esc = m.group(1)
        assert esc in _ESCAPES, "未处理的转义：\\%s" % esc
        return _ESCAPES[esc]

    return "".join(re.sub(r"\\(.)", unescape, body) for body in re.findall(r'"((?:[^"\\]|\\.)*)"', expr))


_m = re.search(r"const PYC_WARM_CODE = ([\s\S]*?);\nlet pycWarmedMtime", PUMP)
assert _m, "domain-stats-pump.cjs 里找不到 PYC_WARM_CODE"
WARM_CODE = _js_string_concat(_m.group(1))
_m = re.search(r"const PYC_WARM_TARGETS = \[([^\]]*)\]", PUMP)
assert _m, "domain-stats-pump.cjs 里找不到 PYC_WARM_TARGETS"
WARM_TARGETS = re.findall(r'"([^"]+)"', _m.group(1))


class PycWarmCodeTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="zusage-pyc-warm-")
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)

    def warm(self, *paths):
        """与泵域同款调用：同一解释器、-B、-c、目标按绝对路径；工作目录是临时目录。"""
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        return subprocess.run([sys.executable, "-B", "-c", WARM_CODE, *(str(p) for p in paths)], cwd=self.root,
                              capture_output=True, text=True, encoding="utf-8", errors="replace", env=env, timeout=120)

    def copy_kernel(self):
        paths = []
        for name in WARM_TARGETS:
            target = self.root / name
            target.write_bytes((ROOT / name).read_bytes())
            paths.append(target)
        return paths

    def test_targets_are_the_four_kernel_modules_and_all_exist(self):
        self.assertEqual(WARM_TARGETS, ["zusage.py", "token_pricing.py", "usage_stats.py", "wb_usage.py"])
        for name in WARM_TARGETS:
            self.assertTrue((ROOT / name).is_file(), name)

    def test_warm_code_writes_checked_hash_pyc_even_with_B(self):
        paths = self.copy_kernel()
        proc = self.warm(*paths)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        # 不断言 stderr 为空：个别机器的 Python 启动时自己会打告警（PYTHONWARNINGS、sitecustomize），
        # 成败只看返回码和下面逐个核对的缓存文件
        for path in paths:
            pyc = Path(importlib.util.cache_from_source(str(path)))
            self.assertTrue(pyc.is_file(), "%s 没写出缓存" % path.name)
            magic, flags, held = struct.unpack("<4sI8s", pyc.read_bytes()[:16])   # 头 16 字节：魔数 4、标志 4、源码哈希 8
            self.assertEqual(magic, importlib.util.MAGIC_NUMBER, path.name)
            self.assertEqual(flags, 0b11, "%s 的缓存不是 CHECKED_HASH" % path.name)   # 0b11 = 带哈希校验位
            self.assertEqual(held, importlib.util.source_hash(path.read_bytes()), "%s 的缓存头存的不是当前源码的哈希" % path.name)

    def test_broken_source_fails_with_a_nonzero_exit(self):
        bad = self.root / "broken.py"
        bad.write_text("def f(:\n", encoding="utf-8")
        proc = self.warm(bad)
        self.assertNotEqual(proc.returncode, 0, "语法错误被吞掉了：泵会把这次预热当成功")
        self.assertIn("broken.py", proc.stderr)
        self.assertFalse(Path(importlib.util.cache_from_source(str(bad))).exists())

    def test_missing_target_fails_with_a_nonzero_exit(self):
        proc = self.warm(self.root / "vanished.py")
        self.assertNotEqual(proc.returncode, 0, "目标不存在被吞掉了")
        self.assertIn("vanished.py", proc.stderr)


if __name__ == "__main__":
    unittest.main()
