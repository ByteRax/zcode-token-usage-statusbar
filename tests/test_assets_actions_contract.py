# -*- coding: utf-8 -*-
"""文件动作分册的跨语言契约（specs/session-assets-actions.md §12）。

主进程入口（inject-main.cjs，冷文件）、扩展进程（extension-assets.cjs）与数据层（assets_query.py）运行时没法共享代码，
各留了一份常量；这里用用例钉住几处逐字相同，免得一处改了另一处没跟上：

- 可执行 / 脚本后缀表：主进程 ↔ 扩展进程，并且等于分册 §5.6 写明的三张宿主清单；
- 引用路径的拒绝清单：主进程的镜像 ↔ 数据层的常量；
- 单个资源的字节上限：主进程 ↔ 数据层；
- 主进程写进结果文件的错误码与原因标记都在分册 §5.5 的表内，错误码都在总纲 §8 的集合内；
- 主进程写得出的每一种结果，扩展进程的结果校验都收（状态、错误码、原因标记各在它的集合里）——合流时发现扩展进程的
  原因白名单少了 `no_original_file` 与 `internal` 两个主进程写得出的标记，那两张结果会被当畸形丢掉、动作只能等到超时。

只读源码，不起任何进程、不碰任何数据库。
"""
import json
import re
import unittest
from pathlib import Path

from tests.helpers.session_assets_case import load_modules

ROOT = Path(__file__).resolve().parents[1]
INJECT = (ROOT / "inject-main.cjs").read_text(encoding="utf-8")
EXT = (ROOT / "plugins" / "zcode-token-usage-statusbar" / "extension-assets.cjs").read_text(encoding="utf-8")
P4_START = "/* ---------- 会话资源中心 P4"
P4_END = "/* ---------- 统计详情中心"
P4 = INJECT[INJECT.index(P4_START):INJECT.index(P4_END)]

# 分册 §5.6：宿主的可执行 / 脚本后缀清单逐字照搬（按平台分表）；Windows 另加 py / pyw（宿主清单里没有）
HOST_EXEC_EXTENSIONS = {
    "darwin": ["app", "command", "tool", "terminal", "scpt", "scptd", "applescript", "workflow", "action", "pkg", "mpkg",
               "fileloc", "inetloc", "webloc", "mobileconfig", "jar", "osax", "prefpane"],
    "win32": ["exe", "com", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "lnk", "url", "scr",
              "pif", "msi", "msp", "reg", "cpl", "inf", "appref-ms", "settingcontent-ms", "jar", "py", "pyw"],
    "linux": ["desktop", "sh", "run", "appimage", "jar"],
}
# 分册 §5.3：打开之前要先问一次的网页类后缀
ACTIVE_EXTENSIONS = ["html", "htm", "xhtml", "xht", "shtml", "svg", "svgz", "mht", "mhtml", "webarchive"]
# 分册 §5.5：主进程可能写出的错误码与原因标记（internal 是执行链意外抛错时的兜底）
RESULT_ERRORS = frozenset(("invalid_input", "expired", "unavailable", "multi_window", "denied", "local_missing", "changed", "too_large"))
RESULT_REASONS = frozenset(("bad_ticket", "ticket_ttl", "replayed", "invalid_path", "outside_staging", "deny_list",
                            "not_regular_file", "size_mismatch", "executable_file", "no_original_file", "unsafe_destination",
                            "same_file", "write_failed", "open_failed", "internal"))
RESULT_STATES = frozenset(("succeeded", "cancelled", "failed"))


def _strings(body):
    return [part.strip().strip('"') for part in body.split(",") if part.strip()]


def frozen_array(source, name):
    match = re.search(r"\bconst " + re.escape(name) + r" = Object\.freeze\(\[([^\]]*)\]\)", source)
    if match is None:
        raise AssertionError("源码里找不到冻结数组 " + name)
    return _strings(match.group(1))


def exec_extensions(source):
    match = re.search(r"\bconst ASSETS_EXEC_EXTENSIONS = Object\.freeze\(\{(.*?)\}\);", source, re.S)
    if match is None:
        raise AssertionError("源码里找不到 ASSETS_EXEC_EXTENSIONS")
    tables = {}
    for platform, body in re.findall(r"(\w+):\s*(?:Object\.freeze\()?\[([^\]]*)\]", match.group(1)):
        tables[platform] = _strings(body)
    return tables


def plain_array(source, name):
    match = re.search(r"\bconst " + re.escape(name) + r" = \[(.*?)\];", source, re.S)
    if match is None:
        raise AssertionError("源码里找不到数组 " + name)
    return _strings(match.group(1))


def js_string_set(source, name):
    """扩展进程里的 `const NAME = new Set([...])`：只收逐字写出的字符串字面量。"""
    match = re.search(r"\bconst " + re.escape(name) + r" = new Set\(\[(.*?)\]\);", source, re.S)
    if match is None:
        raise AssertionError("源码里找不到集合 " + name)
    return _strings(match.group(1))


def bytes_literal(source, name):
    match = re.search(r"\bconst " + re.escape(name) + r" = (\d+) \* (\d+) \* (\d+);", source)
    if match is None:
        raise AssertionError("源码里找不到字节上限 " + name)
    return int(match.group(1)) * int(match.group(2)) * int(match.group(3))


def result_codes(source):
    """主进程里所有写结果的地方：done(...) / assetsFinish(...) 的字面量入参与 { error, reason } 字面量。"""
    found = set()
    for state, error, reason in re.findall(
            r'(?:\bdone|assetsFinish)\((?:[^"(),]+,\s*)?"([a-z_]+)"(?:,\s*"([a-z_]+)")?(?:,\s*"([a-z_]+)")?\)', source):
        found.add((state, error or None, reason or None))
    for error, reason in re.findall(r'\{\s*error:\s*"([a-z_]+)"(?:,\s*reason:\s*"([a-z_]+)")?\s*\}', source):
        found.add(("failed", error, reason or None))
    return found


class ActionsContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.aq, _ = load_modules("actions_contract")

    def test_exec_extensions_match_between_processes(self):
        self.assertEqual(exec_extensions(P4), exec_extensions(EXT))

    def test_exec_extensions_are_the_host_lists(self):
        self.assertEqual(exec_extensions(P4), HOST_EXEC_EXTENSIONS)
        self.assertEqual(exec_extensions(EXT), HOST_EXEC_EXTENSIONS)

    def test_active_extensions_are_the_spec_list(self):
        self.assertEqual(frozen_array(P4, "ASSETS_ACTIVE_EXTENSIONS"), ACTIVE_EXTENSIONS)
        self.assertEqual(frozen_array(P4, "ASSETS_ACTIVE_EXTENSIONS").count("html"), 1)
        # 可执行后缀与「先问一次」的后缀不相交：前者是直接拒绝，不问
        for platform, table in HOST_EXEC_EXTENSIONS.items():
            self.assertEqual(set(table) & set(ACTIVE_EXTENSIONS), set(), platform)

    def test_deny_lists_match_the_data_layer(self):
        aq = self.aq
        self.assertEqual(frozen_array(P4, "ASSETS_DENY_HOME_DIRS"), list(aq._HOME_DENY_DIRS))
        self.assertEqual(frozen_array(P4, "ASSETS_DENY_SYSTEM_DIRS"), list(aq._SYSTEM_DENY_DIRS))
        self.assertEqual(frozen_array(P4, "ASSETS_DENY_FILE_SUFFIXES"), list(aq._DENY_FILE_SUFFIXES))
        self.assertEqual(frozen_array(P4, "ASSETS_DENY_FILE_PREFIXES"), list(aq._DENY_FILE_PREFIXES))
        self.assertEqual(frozen_array(P4, "ASSETS_DENY_FILE_NAMES"), list(aq._DENY_FILE_NAMES))
        match = re.search(r"\bconst ASSETS_DENY_WIN_CREDENTIAL_DIRS = Object\.freeze\(\[(.*?)\]\);", P4, re.S)
        self.assertIsNotNone(match, "源码里找不到 ASSETS_DENY_WIN_CREDENTIAL_DIRS")
        self.assertEqual(json.loads("[" + match.group(1) + "]"), [list(pair) for pair in aq._WIN_CREDENTIAL_DIRS])

    def test_file_max_bytes_match_the_data_layer(self):
        self.assertEqual(bytes_literal(P4, "ASSETS_FILE_MAX_BYTES"), self.aq.FILE_MAX_BYTES)

    def test_result_codes_stay_inside_the_spec_tables(self):
        found = result_codes(P4)
        self.assertTrue(found, "应当能从主进程源码里读出结果码")
        match = re.search(r"\bconst ASSETS_ERROR_CODES = \[(.*?)\];", INJECT, re.S)
        self.assertIsNotNone(match, "源码里找不到总纲错误码集合 ASSETS_ERROR_CODES")
        master = _strings(match.group(1))
        for state, error, reason in found:
            self.assertIn(state, RESULT_STATES, (state, error, reason))
            self.assertIn(reason, RESULT_REASONS | {None}, (state, error, reason))   # 没有细分标记时是 None
            if state == "failed":
                self.assertIn(error, RESULT_ERRORS, (state, error, reason))
                self.assertIn(error, master, (state, error, reason))                  # 也在总纲 §8 的集合里
            else:
                self.assertIsNone(error, (state, error, reason))                      # 成功与取消不带错误码

    def test_results_the_main_process_writes_are_accepted_by_the_extension(self):
        states = js_string_set(EXT, "RESULT_STATES")
        reasons = js_string_set(EXT, "RESULT_REASONS")
        ack = js_string_set(EXT, "ACK_ERROR_CODES")
        self.assertEqual(sorted(states), sorted(RESULT_STATES))
        self.assertEqual(ack, plain_array(INJECT, "ASSETS_ERROR_CODES"), "两份总纲错误码词表逐字相同")
        self.assertEqual(set(reasons), RESULT_REASONS | {"disabled"})     # disabled 只出现在扩展进程自己的同步失败里
        for state, error, reason in result_codes(P4):
            self.assertIn(state, states, (state, error, reason))
            if error is not None:
                self.assertIn(error, ack, (state, error, reason))
            if reason is not None:
                self.assertIn(reason, reasons, (state, error, reason))

    def test_main_entry_copies_are_identical(self):
        copy = (ROOT / "plugins" / "zcode-token-usage-statusbar" / "inject-main.cjs").read_text(encoding="utf-8")
        self.assertEqual(copy, INJECT)

    def test_assets_block_takes_no_new_dependency_and_no_timer(self):
        block = INJECT[INJECT.index("/* ---------- 会话资源中心"):INJECT.index(P4_END)]
        self.assertEqual(re.findall(r'require\("([^"]+)"\)', block), [])
        self.assertNotIn("setInterval(", block)
        self.assertNotRegex(P4, r"set(Interval|Timeout)\(")


if __name__ == "__main__":
    unittest.main()
