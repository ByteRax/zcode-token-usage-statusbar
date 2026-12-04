# -*- coding: utf-8 -*-
"""RaxBox Foundation P03 host registry 契约测试（specs/raxbox-foundation.md §3）。

验收矩阵 H01-H06：显式 host/agent 优先级、双宿主并存默认 zcode、未知宿主 fail-closed、
能力域投影无假零、per-call 路由不写进程覆盖（H05，见 H02 类内用例）、registry 纯函数
无副作用（H06）。
registry 层是从既有常量/函数派生的只读内省（ADR-0002），本文件同时锁旧入口行为逐字不变。
隔离：os.environ 清空 ZUSAGE_*/客户端指纹 env；config 走 _effective_host_cfg 替身，
不读真实文件、不触真实库。

运行：python3 -B -m unittest tests/test_host_registry.py
"""
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = load("host_registry_zusage", REPO / "zusage.py")

CLEAN_ENV = {k: v for k, v in os.environ.items()
             if k not in ("ZUSAGE_HOST", "ZUSAGE_AGENT", "ZUSAGE_WORKBUDDY_DB",
                          "CODEBUDDY_PLUGIN_ROOT", "ZCODE_PLUGIN_ROOT",
                          "ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB", "ZCODE_DATA_BASE_DIR")}
CFG = {"context_window": 128000}


def cfg_host(value):
    cfg = dict(CFG)
    if value is not None:
        cfg["host"] = value
    return cfg


class HostRegistryBase(unittest.TestCase):
    def setUp(self):
        env_patch = mock.patch.dict(os.environ, CLEAN_ENV, clear=True)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.tmp = tempfile.TemporaryDirectory(prefix="zusage-host-registry-")
        self.addCleanup(self.tmp.cleanup)

    def patch_cfg(self, host=None):
        patch = mock.patch.object(zusage, "_effective_host_cfg",
                                  side_effect=lambda cfg=None, **kw: cfg_host(host))
        patch.start()
        self.addCleanup(patch.stop)

    def patch_agent(self, agent):
        patch = mock.patch.object(zusage, "detect_agent", return_value=agent)
        patch.start()
        self.addCleanup(patch.stop)


class H01PriorityTests(HostRegistryBase):
    def test_explicit_override_wins_over_env_and_config(self):
        self.patch_cfg(host="workbuddy")
        with mock.patch.dict(os.environ, {"ZUSAGE_HOST": "workbuddy"}):
            zusage.set_host("zcode")
            self.addCleanup(zusage.set_host, None)
            self.assertEqual(zusage.resolve_host(cfg=CFG), zusage.HOST_ZCODE)
            self.assertEqual(zusage.host_source(cfg=CFG), "cli")

    def test_env_beats_config(self):
        self.patch_cfg(host="zcode")
        with mock.patch.dict(os.environ, {"ZUSAGE_HOST": "workbuddy"}):
            self.assertEqual(zusage.resolve_host(cfg=CFG), zusage.HOST_WORKBUDDY)
            self.assertEqual(zusage.host_source(cfg=CFG), "env")

    def test_config_selects_host(self):
        self.patch_cfg(host="workbuddy")
        self.assertEqual(zusage.resolve_host(cfg=CFG), zusage.HOST_WORKBUDDY)
        self.assertEqual(zusage.host_source(cfg=CFG), "config")

    def test_follow_agent_false_skips_agent_branch(self):
        self.patch_cfg()
        self.patch_agent(zusage.AGENT_WORKBUDDY)
        self.assertEqual(zusage.resolve_host(cfg=CFG), zusage.HOST_WORKBUDDY,
                         "既有语义：WorkBuddy 构建跟随")
        self.assertEqual(zusage.host_source(cfg=CFG), "agent")
        self.assertEqual(zusage.resolve_host(cfg=CFG, follow_agent=False), zusage.HOST_ZCODE,
                         "显式路由：跳过 agent 跟随")
        self.assertEqual(zusage.host_source(cfg=CFG, follow_agent=False), "default")

    def test_follow_agent_true_keeps_legacy_semantics(self):
        self.patch_cfg()
        self.patch_agent(zusage.AGENT_WORKBUDDY)
        self.assertEqual(zusage.resolve_host(cfg=CFG, follow_agent=True), zusage.HOST_WORKBUDDY)

    def test_follow_agent_does_not_touch_explicit_config(self):
        self.patch_cfg(host="zcode")
        self.patch_agent(zusage.AGENT_WORKBUDDY)
        self.assertEqual(zusage.resolve_host(cfg=CFG, follow_agent=False), zusage.HOST_ZCODE)
        self.patch_cfg(host="workbuddy")
        self.assertEqual(zusage.resolve_host(cfg=CFG, follow_agent=False), zusage.HOST_WORKBUDDY,
                         "显式 config 优先级不受 follow_agent 影响")


class H02CoexistenceTests(HostRegistryBase):
    def test_default_stays_zcode_even_when_workbuddy_db_exists(self):
        self.patch_cfg()
        self.patch_agent(zusage.AGENT_ZCODE)
        db = Path(self.tmp.name) / "workbuddy.db"
        db.write_bytes(b"")
        with mock.patch.dict(os.environ, {"ZUSAGE_WORKBUDDY_DB": str(db)}), \
                mock.patch.object(zusage, "workbuddy_db_path", return_value=db):
            self.assertEqual(zusage.resolve_host(cfg=CFG), zusage.HOST_ZCODE)

    def test_registry_lists_both_hosts_stable_order(self):
        first = zusage.registry_describe()
        second = zusage.registry_describe()
        self.assertEqual([h["host"] for h in first["hosts"]],
                         [zusage.HOST_ZCODE, zusage.HOST_WORKBUDDY])
        self.assertEqual(first, second, "registry_describe 纯函数：两次调用一致")

    def test_override_parameter_is_per_call(self):
        self.patch_cfg()
        self.assertIsNone(zusage._HOST_OVERRIDE)
        self.assertEqual(zusage.resolve_host(override="wb", cfg=CFG), zusage.HOST_WORKBUDDY)
        self.assertEqual(zusage.resolve_host(override="zcode", cfg=CFG), zusage.HOST_ZCODE)
        self.assertIsNone(zusage._HOST_OVERRIDE, "resolve_host 的 override 参数不写进程覆盖")


class H03FailClosedTests(HostRegistryBase):
    def test_registry_host_unknown_fail_closed(self):
        for value in ("unknown-host", "", None, "ZCodebox", " zcode "):
            record = zusage.registry_host(value)
            if value == " zcode ":
                self.assertEqual(record["host"], zusage.HOST_ZCODE, "空白归一后命中")
            else:
                self.assertIsNone(record, f"未知值 {value!r} fail-closed，绝不回退 zcode")

    def test_set_host_unknown_raises(self):
        with self.assertRaises(ValueError):
            zusage.set_host("unknown-host")

    def test_registry_aliases_copy_and_alias_hits(self):
        aliases = zusage.registry_aliases()
        aliases["injected"] = zusage.HOST_ZCODE
        self.assertNotIn("injected", zusage._HOST_ALIASES, "返回副本，不改内部表")
        self.assertEqual(zusage.normalize_host("wb"), zusage.HOST_WORKBUDDY)
        self.assertEqual(zusage.normalize_host("z-code"), zusage.HOST_ZCODE)

    def test_agent_follow_branch_only_fires_for_workbuddy_build(self):
        self.patch_cfg()
        self.patch_agent(zusage.AGENT_ZCODE)
        self.assertEqual(zusage.resolve_host(cfg=CFG), zusage.HOST_ZCODE,
                         "ZCode 构建恒 zcode（agent 跟随不触发）")


class H04CapabilityTests(HostRegistryBase):
    def test_caps_have_full_key_set_both_hosts(self):
        expected = set(zusage.HOST_CAPS[zusage.HOST_ZCODE])
        for host in zusage.HOSTS:
            self.assertEqual(set(zusage.host_caps(host)), expected,
                             "能力表键集两宿主一致；不可得=False 而非缺键（无假零/无缺键歧义）")

    def test_wb_runtime_degradation_marks_unavailable(self):
        with mock.patch.object(zusage, "_wb_usage", None):
            caps = zusage.host_caps(zusage.HOST_WORKBUDDY)
        self.assertEqual(caps["credits"], True, "credits 来自 session_usage，不受正文解析影响")
        for key in ("tokens", "tps", "tools", "transcript", "cost"):
            self.assertIs(caps[key], False, f"{key} 在解析器缺席时降级为 False")

    def test_capability_domains_projection_facts(self):
        describe = zusage.registry_describe()
        by_host = {h["host"]: h for h in describe["hosts"]}
        self.assertNotIn("credits", [k for k, v in by_host["zcode"]["caps"].items() if v],
                         "zcode credits=False（静态表），投影如实")
        zcode_agent = next(a for a in describe["agents"] if a["agent"] == zusage.AGENT_ZCODE)
        wb_agent = next(a for a in describe["agents"] if a["agent"] == zusage.AGENT_WORKBUDDY)
        cli_agent = next(a for a in describe["agents"] if a["agent"] == zusage.AGENT_CLI)
        # 精确相等：无遗漏也无发明（R03R 第一轮——in 域断言挡不住发明条目注入）
        self.assertEqual(zcode_agent["domains"],
                         {"data": ["mcp", "rate_line"], "presentation": ["overlay"],
                          "action": ["commands", "updater"]})
        self.assertEqual(wb_agent["domains"],
                         {"data": ["mcp"], "presentation": ["overlay"], "action": ["commands"]})
        self.assertEqual(cli_agent["domains"],
                         {"data": ["mcp"], "presentation": [], "action": ["commands"]})
        self.assertEqual(describe["capability_domains"], ("data", "presentation", "action"))

    def test_follow_agent_false_still_honors_auto_config(self):
        # follow_agent 只跳 agent 跟随分支；config.host="auto" 是显式配置，
        # False 下仍按库存在性探测（R03R 第一轮：交汇点钉死，防 auto 分支被误门控）
        self.patch_agent(zusage.AGENT_WORKBUDDY)
        zcode_db = Path(self.tmp.name) / "zcode.db"
        wb_db = Path(self.tmp.name) / "workbuddy.db"
        with mock.patch.object(zusage, "_effective_host_cfg",
                               side_effect=lambda cfg=None, **kw: cfg_host("auto")), \
                mock.patch.object(zusage, "zcode_db_path", return_value=zcode_db), \
                mock.patch.object(zusage, "workbuddy_db_path", return_value=wb_db):
            zcode_db.write_bytes(b"")
            self.assertEqual(zusage.resolve_host(cfg=CFG, follow_agent=False),
                             zusage.HOST_ZCODE, "auto：zcode 库在场即 zcode")
            self.assertEqual(zusage.host_source(cfg=CFG, follow_agent=False), "auto")
            zcode_db.unlink()
            wb_db.write_bytes(b"")
            self.assertEqual(zusage.resolve_host(cfg=CFG, follow_agent=False),
                             zusage.HOST_WORKBUDDY, "auto：zcode 缺失且 wb 在场→workbuddy")

    def test_registry_agents_stable_order(self):
        # R08R 第一轮：agents 顺序未锁定（AGENTS + (AGENT_CLI,) 的拼接形态）
        self.assertEqual([a["agent"] for a in zusage.registry_agents()],
                         [zusage.AGENT_ZCODE, zusage.AGENT_WORKBUDDY, zusage.AGENT_CLI])

    def test_registry_shape_stable(self):
        describe = zusage.registry_describe()
        self.assertEqual(set(describe), {"capability_domains", "hosts", "agents", "aliases"})
        for entry in describe["hosts"]:
            self.assertEqual(set(entry), {"host", "label", "caps"})
        for entry in describe["agents"]:
            self.assertEqual(set(entry), {"agent", "strategy", "domains"})
            self.assertEqual(set(entry["domains"]), {"data", "presentation", "action"})


class H06PurityTests(HostRegistryBase):
    def test_registry_describe_no_fileside_effects(self):
        before = sorted(os.listdir(self.tmp.name))
        zusage.registry_describe()
        zusage.registry_host("wb")
        zusage.registry_aliases()
        self.assertEqual(sorted(os.listdir(self.tmp.name)), before, "无文件落盘")

    def test_registry_does_not_read_runtime_config_when_cfg_given(self):
        # _effective_host_cfg 被替身后 registry_* 全链不应触发真实文件读
        # （resolve_host 只在 auto 分支探库；registry_* 不调 resolve_host）。
        self.patch_cfg()
        with mock.patch.object(zusage, "zcode_db_path", side_effect=AssertionError("registry 不应探库")):
            zusage.registry_describe()


if __name__ == "__main__":
    unittest.main()
