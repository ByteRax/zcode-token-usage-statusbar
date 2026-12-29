"""构建登记表单源契约（2026-12-15 三轮 §8.1）与 F01 验证闭包：
同一份「产物 ↔ 构建器 ↔ 源码目录」事实在 verify_js_transform / deploy_hot / sync_plugin /
release_tool 各有一份视图，本文件钉死它们互相一致；并发 transform 闭环必须把验证步带进
sync_plugin 的依赖闭包。"""
import importlib.util
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from tests.helpers.py_test_support import load_module  # noqa: E402

verify = load_module("registry_verify", ROOT / "scripts" / "verify_js_transform.py")
deploy_hot = load_module("registry_deploy_hot", ROOT / "scripts" / "deploy_hot.py")
sync_plugin = load_module("registry_sync_plugin", ROOT / "sync_plugin.py")
import check_all  # noqa: E402


def load_release_tool():
    spec = importlib.util.spec_from_file_location("registry_release_tool", ROOT / "release_tool.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _test_impl_product_specs_match_deploy_hot_bundle_specs():
    deploy_specs = {name: spec for name, spec in deploy_hot._BUNDLE_SPECS.items()}
    for label, builder_rel, mode, src_rel in verify.PRODUCT_SPECS:
        # deploy_hot 以运行目录文件名为键（market 产物在插件目录，label 带前缀）：按 basename 对齐
        deploy_name = label.rsplit("/", 1)[-1]
        assert deploy_name in deploy_specs, f"deploy_hot._BUNDLE_SPECS 缺 {deploy_name}"
        d_builder, d_src, d_mode = deploy_specs[deploy_name]
        assert d_builder == builder_rel and d_src == src_rel and d_mode == mode, deploy_name
    assert "extension-view-assets.js" in deploy_specs, "assets-view 页面不去注释，不在转换验证集"


def _test_impl_bundle_builders_registered_in_sync_plugin():
    builders = {name for name, _ in sync_plugin._BUNDLE_BUILDERS}
    for _label, builder_rel, _mode, _src in verify.PRODUCT_SPECS:
        assert Path(builder_rel).name in builders, builder_rel
    assert "build_assets_view.py" in builders
    assert "build_community_view.py" in builders


def _test_impl_release_tool_covers_all_transform_gear():
    tool = load_release_tool()
    for _label, builder_rel, _mode, _src in verify.PRODUCT_SPECS:
        builder = "scripts/" + Path(builder_rel).name
        assert builder in tool.VERIFICATION_SOURCES or builder in tool.USCRIPT_SOURCES, builder
    assert "scripts/js_strip_comments.py" in tool.USCRIPT_SOURCES
    for gear in ("scripts/verify_js_transform.py", "scripts/verify_js_transform.cjs",
                 "scripts/vendor/acorn/acorn.js"):
        assert gear in tool.VERIFICATION_SOURCES, gear


def _test_impl_bundle_source_files_exist_and_match_builder_rules():
    files = verify.bundle_source_files(ROOT)
    assert files and all((ROOT / f).is_file() for f in files)
    assert any(f.startswith("src/market/") for f in files), "market 按层枚举不得为空"
    assert len(files) == len(set(files))


def _test_impl_f01_sync_plugin_closure_carries_transform_verifier():
    """任何会触发 sync_plugin 的选测子集都必须带上独立转换验证（F01）。"""
    node = mock.Mock()
    steps = [step for stage in check_all.quick_stages(node, "<临时目录>") for step in stage]
    chosen = check_all.select_quick_steps(["sync_plugin"], steps)
    assert chosen.get("verify_js_transform") == "requires:sync_plugin"


def _test_impl_f01_all_shard_families_closure_includes_verifier():
    rules = json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))
    node = mock.Mock()
    steps = [step for stage in check_all.quick_stages(node, "<临时目录>") for step in stage]
    for family in ("fam_overlay", "fam_quota", "fam_puller", "fam_sysmon", "fam_pet", "fam_market",
                   "fam_build_transform"):
        rule = next(r for r in rules["rules"] if r["id"] == family)
        chosen = check_all.select_quick_steps(list(rule["required_quick"]), steps)
        # 2.3-M2：required_quick 必须整体被闭包满足（QUICK_SATISFIED 的别名展开——
        # build_overlay 等由 sync_plugin 整步满足）；删任一条——如 sync_plugin——都要红
        satisfied = getattr(check_all, "QUICK_SATISFIED", {})
        for required in rule["required_quick"]:
            options = satisfied.get(required, (required,))
            assert set(options) & set(chosen), f"{family} 的 dev 闭包缺 {required}"
    # 2.3-M2：关键族的最小点名集独立于规则文件钉死（删任一条都要红，不随文件内容漂移）
    pinned_required = {"fam_build_transform": ("sync_plugin", "verify_js_transform")}
    for family, minimum in pinned_required.items():
        rule = next(r for r in rules["rules"] if r["id"] == family)
        missing = set(minimum) - set(rule["required_quick"])
        assert not missing, f"{family} 的 required_quick 缺 {missing}"



def _test_impl_bundle_specs_plus_extension_view_whitelist():
    # 2.3-A9 M8：_BUNDLE_SPECS − 转换验证集 的差集必须恰为两个不去注释的视图页
    # （assets-view、community-view；新增产物必须显式登记）
    product_names = {label.rsplit("/", 1)[-1] for label, _b, _m, _s in verify.PRODUCT_SPECS}
    extra = set(deploy_hot._BUNDLE_SPECS) - product_names
    assert extra == {"extension-view-assets.js", "extension-view-community.js"}, extra


def _test_impl_full_fallback_globs_cover_transform_gear():
    # 2.3-A9 M4/M5：转换器/裁判必须在 full_fallback_globs 里——改动即 FULL_FALLBACK 全量预检
    rules = json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))
    globs = set(rules.get("full_fallback_globs") or ())
    for required in ("scripts/js_strip_comments.py", "scripts/verify_js_transform.py",
                     "scripts/verify_js_transform.cjs"):
        assert required in globs, f"full_fallback_globs 缺 {required}"


def _test_impl_build_transform_family_pins_gear_and_tests():
    # 2.3-A9 M3/M6：族内 source_globs/python_patterns 的内容必须钉死——删边后变异测试才有红可落
    rules = json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))
    rule = next(r for r in rules["rules"] if r["id"] == "fam_build_transform")
    for required in ("scripts/js_strip_comments.py", "scripts/verify_js_transform.py",
                     "scripts/verify_js_transform.cjs", "scripts/vendor/acorn/**"):
        assert required in rule.get("source_globs", []), f"source_globs 缺 {required}"
    for required in ("tests/test_verify_js_transform.py", "tests/test_js_strip_comments.py"):
        assert required in rule.get("python_patterns", []), f"python_patterns 缺 {required}"


def _test_impl_userscript_names_match_release_tool():
    # 2.3-A9：油猴产物名单两处声明必须逐项相等（新增变体须两处同登记）
    release_tool = load_release_tool()
    # 油猴产物名单的真实单一源在 build_mobile_userscript.USCRIPT_NAMES；release_tool 引用它
    builder = load_module("registry_mobile_builder", ROOT / "scripts" / "build_mobile_userscript.py")
    assert {builder.RELEASE_NAME, builder.DEBUG_NAME} == set(release_tool.USCRIPT_NAMES), (
        {builder.RELEASE_NAME, builder.DEBUG_NAME} ^ set(release_tool.USCRIPT_NAMES))


class BuildRegistryTests(unittest.TestCase):
    def test_product_specs_match_deploy_hot_bundle_specs(self):
        _test_impl_product_specs_match_deploy_hot_bundle_specs()

    def test_bundle_builders_registered_in_sync_plugin(self):
        _test_impl_bundle_builders_registered_in_sync_plugin()

    def test_release_tool_covers_all_transform_gear(self):
        _test_impl_release_tool_covers_all_transform_gear()

    def test_bundle_source_files_exist_and_match_builder_rules(self):
        _test_impl_bundle_source_files_exist_and_match_builder_rules()

    def test_f01_sync_plugin_closure_carries_transform_verifier(self):
        _test_impl_f01_sync_plugin_closure_carries_transform_verifier()

    def test_f01_all_shard_families_closure_includes_verifier(self):
        _test_impl_f01_all_shard_families_closure_includes_verifier()

    def test_bundle_specs_plus_extension_view_whitelist(self):
        _test_impl_bundle_specs_plus_extension_view_whitelist()

    def test_full_fallback_globs_cover_transform_gear(self):
        _test_impl_full_fallback_globs_cover_transform_gear()

    def test_build_transform_family_pins_gear_and_tests(self):
        _test_impl_build_transform_family_pins_gear_and_tests()

    def test_userscript_names_match_release_tool(self):
        _test_impl_userscript_names_match_release_tool()

    def test_verify_products_set_matches_deploy_hot_gate(self):
        # 红队三轮 3：deploy_hot._VERIFY_PRODUCTS 是第四份清单——漏钉会让新产物静默跳过部署前验证
        expected = {label.rsplit("/", 1)[-1] for label, _b, _m, _s in verify.PRODUCT_SPECS}
        assert expected == set(deploy_hot._VERIFY_PRODUCTS), (
            expected ^ set(deploy_hot._VERIFY_PRODUCTS))


if __name__ == "__main__":
    unittest.main()
