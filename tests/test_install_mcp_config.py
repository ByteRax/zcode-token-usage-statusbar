# -*- coding: utf-8 -*-
"""install.py 宿主 config.json 写入契约回归（2026-10-24 夜间扫描）。

覆盖：
- 旧 MCP 注册名迁移用原始字符串遍历匹配（json.dumps 转义反斜杠，Windows 路径永不命中）。
- 合法 JSON 非对象 → 拒绝改写（不裸崩 AttributeError、不默默重建）。
- --dry-run 不创建 ~/.zcode/commands 目录（帮助文本承诺不写任何文件）。
- 写入走同目录临时文件 + os.replace（截断写窗口消除）。
- 宿主版本不低于 3.17.1 时注册条目声明 isolation:workspace（同工作区的会话共用一份进程）；
  旧宿主与读不到版本时不声明，保住 MCP 注册（specs/standalone-mcp-workspace-isolation.md）。

运行：python3 -B -m unittest discover -s tests -p 'test_install_mcp_config.py'
"""
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import make_asar

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("install_mcp_config_test", ROOT / "install.py")
installer = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(installer)


class McpConfigTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.home = self.root / "home"
        self.here = self.root / "repo"
        self.data = self.root / "data"
        for d in (self.home, self.here, self.data):
            d.mkdir(parents=True)
        (self.here / "usage.command.md").write_text("# /usage\n", encoding="utf-8")
        self.config = self.home / ".zcode" / "cli" / "config.json"
        self.config.parent.mkdir(parents=True)
        self.commands = self.home / ".zcode" / "commands"
        for p, v in ((installer, "ZCODE_CONFIG"), (installer, "DATA_DIR"), (installer, "HERE"), (installer, "COMMANDS_DIR")):
            patcher = mock.patch.object(p, v, {"ZCODE_CONFIG": self.config, "DATA_DIR": self.data,
                                               "HERE": self.here, "COMMANDS_DIR": self.commands}[v])
            patcher.start()
            self.addCleanup(patcher.stop)
        sudo = mock.patch.object(installer, "_sudo_user", lambda: None)   # 防真实 sudo 环境走 chown 分支
        sudo.start()
        self.addCleanup(sudo.stop)

    def test_old_name_migration_matches_windows_backslash_paths(self):
        data_dir = Path(r"C:\Users\u\zcode-plugin")
        win_path = str(data_dir / "usage_mcp.py")   # 与 install.py 拼接 ours 的同一形式
        self.config.write_text(json.dumps({"mcp": {"servers": {
            "token-usage": {"command": r"C:\Python39\python.exe", "args": [win_path]},
        }}}), encoding="utf-8")
        with mock.patch.object(installer, "DATA_DIR", data_dir), mock.patch("builtins.print"):
            ok = installer.register_mcp(dry=False, dev=False)
        self.assertTrue(ok)
        data = json.loads(self.config.read_text(encoding="utf-8"))
        self.assertNotIn("token-usage", data["mcp"]["servers"],
                         "旧注册被迁移移除（曾因 json.dumps 反斜杠转义永不匹配而残留）")
        self.assertIn(installer.MCP_NAME, data["mcp"]["servers"])

    def test_non_object_config_is_rejected_not_crashing(self):
        self.config.write_text(json.dumps(["not", "an", "object"]), encoding="utf-8")
        with mock.patch("builtins.print"):
            self.assertFalse(installer.register_mcp(dry=False, dev=False))
        self.assertEqual(json.loads(self.config.read_text(encoding="utf-8")), ["not", "an", "object"],
                         "非对象配置不被改写也不被重建")
        with mock.patch("builtins.print"):
            self.assertFalse(installer.remove_mcp(dry=False))
        self.assertEqual(json.loads(self.config.read_text(encoding="utf-8")), ["not", "an", "object"])

    def test_dry_run_does_not_create_commands_dir(self):
        with mock.patch("builtins.print"):
            self.assertTrue(installer.install_command(dry=True))
        self.assertFalse(self.commands.exists(), "dry-run 承诺不写任何文件（含建目录）")
        self.assertTrue(installer.install_command(dry=False))
        self.assertTrue((self.commands / "usage.md").exists())

    def test_config_write_is_atomic_same_dir_replace(self):
        self.config.write_text(json.dumps({"mcp": {"servers": {}}}), encoding="utf-8")
        real_replace, replaced = os.replace, []

        def spy(src, dst):
            replaced.append((Path(src).parent, Path(dst)))
            return real_replace(src, dst)

        with mock.patch.object(installer.os, "replace", side_effect=spy), mock.patch("builtins.print"):
            self.assertTrue(installer.register_mcp(dry=False, dev=False))
        self.assertEqual(len(replaced), 1, "写入经同目录临时文件 + os.replace")
        self.assertEqual(replaced[0][0], self.config.parent, "临时文件与目标同目录")
        self.assertEqual(replaced[0][1], self.config)
        data = json.loads(self.config.read_text(encoding="utf-8"))
        self.assertIn(installer.MCP_NAME, data["mcp"]["servers"])
        self.assertFalse(list(self.config.parent.glob("*.zusage.tmp")), "不留临时文件")

    def test_atomic_write_preserves_original_file_mode(self):
        import stat as stat_mod
        self.config.write_text(json.dumps({"mcp": {"servers": {}}}), encoding="utf-8")
        self.config.chmod(0o600)
        with mock.patch("builtins.print"):
            self.assertTrue(installer.register_mcp(dry=False, dev=False))
        if os.name == "nt":
            # 只跳过这一条断言：Windows 无 POSIX 权限位（st_mode 恒 0o666/0o444），0600 不可观测；
            # 上面的原子写入成功仍照常断言。
            self.skipTest("Windows 无 POSIX 权限位，0600 不可观测")
        self.assertEqual(stat_mod.S_IMODE(self.config.stat().st_mode), 0o600,
                         "os.replace 按新文件落权限，须按原 mode 归位（umask 不放宽 0600）")

    def test_non_object_mcp_sections_are_rejected(self):
        for body in ({"mcp": "oops"}, {"mcp": {"servers": [1, 2]}}, {"mcp": []}):
            self.config.write_text(json.dumps(body), encoding="utf-8")
            with mock.patch("builtins.print"):
                self.assertFalse(installer.register_mcp(dry=False, dev=False), body)
            self.assertEqual(json.loads(self.config.read_text(encoding="utf-8")), body, "异常段不重建不崩")

    def register_with_host(self, version=None, asar=None):
        """按给定宿主版本（asar 内 package.json）注册 MCP，返回写进 config.json 的条目。"""
        if version is not None:
            asar = self.root / "ZCode" / "resources" / "app.asar"
            make_asar(asar, package={"name": "zcode", "version": version})
        with mock.patch("builtins.print"):
            self.assertTrue(installer.register_mcp(dry=False, dev=False, asar=asar))
        return json.loads(self.config.read_text(encoding="utf-8"))["mcp"]["servers"][installer.MCP_NAME]

    def test_supported_host_declares_workspace_isolation(self):
        self.assertEqual(self.register_with_host("4.1.2"),
                         {"command": installer.sys.executable, "args": [str(self.data / "usage_mcp.py")],
                          "isolation": "workspace"})

    def test_floor_host_declares_workspace_isolation(self):
        # 下限本身放行：恰为 3.17.1 的宿主已接受 isolation 字段。
        self.assertEqual(self.register_with_host("3.17.1").get("isolation"), "workspace")

    def test_older_host_keeps_registration_without_isolation(self):
        # 更旧的宿主按 strict 校验丢弃带未知键的整条注册：不得声明，但 MCP 照常注册。
        entry = self.register_with_host("3.15.1")
        self.assertNotIn("isolation", entry)
        self.assertEqual(entry["args"], [str(self.data / "usage_mcp.py")])

    def test_unknown_host_keeps_registration_without_isolation(self):
        garbage = self.root / "not-an-asar.asar"
        garbage.write_bytes(b"PK\x03\x04 not an asar")
        for label, version, asar in (("未传 asar", None, None), ("文件不存在", None, self.root / "missing.asar"),
                                     ("归档损坏", None, garbage), ("版本号不可解析", "4.1.2-beta.1", None)):
            with self.subTest(label):
                self.config.write_text(json.dumps({"mcp": {"servers": {}}}), encoding="utf-8")
                entry = self.register_with_host(version, asar)
                self.assertNotIn("isolation", entry, "读不到宿主版本时保住 MCP 注册本身")
                self.assertIn("command", entry)

    def test_reregistration_upgrades_entry_shape(self):
        # 同名覆盖即更新：旧安装写出的条目没有 isolation，重跑安装器补上。
        self.config.write_text(json.dumps({"mcp": {"servers": {
            installer.MCP_NAME: {"command": "python", "args": ["old/usage_mcp.py"]}}}}), encoding="utf-8")
        self.assertEqual(self.register_with_host("4.1.2").get("isolation"), "workspace")


if __name__ == "__main__":
    unittest.main()
