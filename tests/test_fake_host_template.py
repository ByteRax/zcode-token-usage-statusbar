# -*- coding: utf-8 -*-
"""RaxBox Foundation Q08 契约：最小 adapter 开发模板（specs/raxbox-foundation.md §3）。

正向：从模板实例化 fake host，describe() 与 zusage.registry_host(同 id) 逐键相等
——registry 层被真实消费者使用（模板自校验即消费）；未知 id 走 fail-closed。
反向（无生产自动注册）：registry_describe() 只收录内置两宿主；zusage.py /
usage_mcp.py 源码无 "fake_host" 字样；docs/hosts.md 支持矩阵无 fake host 行。

隔离：env 清空 ZUSAGE_*/客户端指纹键；模板只读仓库内 zusage.py 与 registry 纯函数，
不读配置文件、不触真实库与网络。

运行：python3 -B -m unittest tests/test_fake_host_template.py
"""
import ast
import importlib.util
import os
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
TEMPLATE = REPO / "tests" / "hosts" / "fake_host.py"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = load("fake_host_template_zusage", REPO / "zusage.py")
template = load("fake_host_template_module", TEMPLATE)

# 会改写宿主判定/数据源的 env 一律隔离（registry_* 是纯函数，本组用例不触库）
CLEAN_ENV = {k: v for k, v in os.environ.items()
             if k not in ("ZUSAGE_HOST", "ZUSAGE_AGENT", "ZUSAGE_WORKBUDDY_DB",
                          "ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB", "ZCODE_DATA_BASE_DIR",
                          "CODEBUDDY_PLUGIN_ROOT", "ZCODE_PLUGIN_ROOT")}


class TemplateContractTests(unittest.TestCase):
    def setUp(self):
        patch = mock.patch.dict(os.environ, CLEAN_ENV, clear=True)
        patch.start()
        self.addCleanup(patch.stop)

    def test_describe_matches_registry_record_key_by_key(self):
        """Q08 正向：describe() 与 registry_host(同 id) 逐键相等——模板自校验消费
        的就是 registry 层，caps 以 registry 派生为唯一事实源。"""
        host = template.FakeHost()
        record = zusage.registry_host(host.host_id)
        self.assertIsNotNone(record)
        described = host.describe()
        for key in record:
            self.assertEqual(described[key], record[key], key)
        # 模板产物按声明组装，但组装结果必须与 registry 条目全等（无发明键、无缺键）
        self.assertEqual(described, record)
        # 声明与 registry 派生同源：模板 caps == host_caps 派生
        self.assertEqual(template.FakeHost.caps, zusage.host_caps(template.FakeHost.host_id))

    def test_describe_shape_is_registry_shape(self):
        """registry host 条目形态即模板产物形态（host/label/caps）。"""
        described = template.FakeHost().describe()
        self.assertEqual(set(described), {"host", "label", "caps"})

    def test_probe_is_static_bool_str_and_repeatable(self):
        probe = template.FakeHost().probe()
        self.assertEqual(set(probe), {"ok", "reason"})
        self.assertIsInstance(probe["ok"], bool)
        self.assertIsInstance(probe["reason"], str)
        self.assertEqual(probe, template.FakeHost().probe(), "静态探测：两次调用一致")

    def test_unknown_host_id_is_fail_closed(self):
        """未知 id：registry fail-closed（None），模板同形态抛错、绝不回退 zcode。"""
        unknown = "raxbox-fake-unknown"
        self.assertIsNone(zusage.registry_host(unknown))
        host = template.FakeHost()
        host.host_id = unknown
        with self.assertRaises(ValueError):
            host.describe()
        # registry 全量快照也绝不含该未注册名
        self.assertNotIn(unknown,
                         [h["host"] for h in zusage.registry_describe()["hosts"]])

    def test_template_self_check_fail_fast_property(self):
        """模板模块 import 即已通过防呆自校验（能加载到这里就是证据）：
        默认宿主在 HOSTS 内、声明与 registry 一致。"""
        self.assertIn(template.FakeHost.host_id, zusage.HOSTS)
        self.assertEqual(template.FakeHost().describe()["host"], template.FakeHost.host_id)
        # 模板内嵌的 zusage 与本测试加载的 zusage 同源同派生（同一仓库文件）
        self.assertEqual(template.zusage.registry_host("zcode"),
                         zusage.registry_host("zcode"))


class NoProductionAutoRegistrationTests(unittest.TestCase):
    """Q08 反向：模板只存在于测试侧，生产代码与文档面零注册。"""

    def setUp(self):
        patch = mock.patch.dict(os.environ, CLEAN_ENV, clear=True)
        patch.start()
        self.addCleanup(patch.stop)

    def test_registry_contains_exactly_builtin_hosts(self):
        """registry_describe() 收录的宿主恰为内置两宿主：fake host 不在生产注册表。"""
        describe = zusage.registry_describe()
        self.assertEqual([h["host"] for h in describe["hosts"]],
                         list(zusage.HOSTS))
        self.assertEqual(set(h["host"] for h in describe["hosts"]),
                         {"zcode", "workbuddy"})
        self.assertNotIn("raxbox-fake-unknown", describe["aliases"])

    def test_production_sources_do_not_mention_fake_host(self):
        """zusage.py / usage_mcp.py 源码 grep 无 "fake_host" 字样（无 import 路径）。"""
        for name in ("zusage.py", "usage_mcp.py"):
            text = (REPO / name).read_text(encoding="utf-8")
            self.assertNotIn("fake_host", text, name)
            # 双重证明：生产源码的 import 语句不指向 tests/ 包
            tree = ast.parse(text, name)
            for node in ast.walk(tree):
                if isinstance(node, (ast.Import, ast.ImportFrom)):
                    names = [a.name for a in node.names]
                    if isinstance(node, ast.ImportFrom) and node.module:
                        names.append(node.module)
                    for module in names:
                        self.assertFalse(str(module).startswith("tests."),
                                         "%s import 了测试包：%r" % (name, module))

    def test_docs_support_matrix_has_no_fake_host_row(self):
        """docs/hosts.md（支持矩阵所在文档）无 fake host 行：无生产注册的文档面证明。"""
        text = (REPO / "docs" / "hosts.md").read_text(encoding="utf-8")
        self.assertNotIn("fake", text.lower())


if __name__ == "__main__":
    unittest.main()
