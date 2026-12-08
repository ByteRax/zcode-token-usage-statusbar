# -*- coding: utf-8 -*-
"""scripts/check_conventions.py 的自证：每条规则都要「违规样本必红、干净样本必绿」，外加仓库棘轮。

规则表新增一条，SAMPLES 就必须补一行——漏了这里会点名，防止只加了规则却没人证明它真能抓到东西。
ast 与仓库事实类检查各自在临时目录里搭最小样本：分发清单用一个只含常量的 sync_plugin.py 替身。
"""
import contextlib
import io
import json
import re
import subprocess
import unittest
from pathlib import Path

from tests.helpers.py_test_support import load_module

REPO = Path(__file__).resolve().parents[1]
cc = load_module("check_conventions", REPO / "scripts" / "check_conventions.py")

# 规则编号 → (落点文件, 违规文本, 干净文本)
SAMPLES = {
    "CV-01": ("src/overlay/09-x.js", "window.confirm('go')", "zuConfirm('go')"),
    "CV-02": ("src/overlay/07-x.js", "new ResizeObserver(fn)", "new MutationObserver(fn)"),
    "CV-05": ("src/overlay/04-status-rotator-data.js", "requestAnimationFrame(tick)", "setInterval(tick, 65)"),
    "CV-06": ("src/overlay/04-speed-v3-heat.js", "max-width:620-0.1px", "max-width:619.9px"),
    "CV-07": ("src/overlay/08-x.js", "bridge.handle.store.getState()", "handleSnapshot()"),
    "CV-08": ("src/overlay/07-x.js", "zuSpeedFaceHtml(fv, true)", "zuSpeedFaceHtml(fv)"),
    "CV-09": ("src/overlay/01-x.js", "el.classList.add('material-icons')", "el.classList.add('zu-ico')"),
    "CV-10": ("src/overlay/05-status-rotator-runtime.js", "if (el.offsetParent === null) hide()", "if (!el.getClientRects().length) hide()"),
    "CV-11": ("src/overlay/07-x.js", "toggleSubPanel(true)", "subPopShow('pinned')"),
    "CV-12": ("src/overlay/06-x.js", "row.children.map(String)", "Array.prototype.slice.call(row.children).map(String)"),
    "CV-20": ("src/quota/03-x.cjs", "const parse = new Function('j', 'return j')", "const parse = (j) => j"),
    "CV-21": ("src/quota/02-x.cjs", "const z = require('../zusage')", "const z = require('./01-normalizers.cjs')"),
    "CV-22": ("src/quota/03-adapters-plan.cjs", "let enc = raw[credKey]", "let enc = hostCredDecrypt(raw, credKey)"),
    "CV-23": ("src/quota/05-x.cjs", "const a = ADAPTER_BY_ID.get(id)", "const a = adapterOf(id)"),
    "CV-24": ("src/quota/03-adapters-plan.cjs", "crypto.createDecipheriv('aes-256-gcm', k, iv)", "crypto.createHash('sha256')"),
    "CV-25": ("plugin-updater.cjs", "validateCatalog(m)", "readChannel(m)"),
    "CV-26": ("tests/x.test.cjs", "await fetchBytes('https://raw.githubusercontent.com/a/b/c.yml')", "await fetchBytes('https://example.invalid/c.yml')"),
    "CV-27": ("tests/inject-x.test.cjs", "path: path.posix", "path: path"),
    "CV-28": ("tests/x.test.cjs", "test('a', { skip: cond || '' }, () => {})", "test('a', { skip: cond ? 'why' : false }, () => {})"),
    "CV-29": ("scripts/x.sh", "node /tmp/rc-guard/run.js", "WORK=$(mktemp -d /tmp/rc.XXXXXX)"),
    "CV-30": ("zusage.py", "DB = os.environ.get('ZCODE_USAGE_DB')", "DB = os.environ.get('ZUSAGE_DB')"),
    "CV-31": ("zusage.py", "MIN_GEN_MS = 50", "GEN_FLOOR = 50"),
    "CV-51": ("README.md", "运行 `zcode-token-usage-statusbar:/usage`", "运行 `/usage`"),
    "CV-52": ("README.md", "实时精准统计", "按请求完成时刻统计"),
    "CV-53": ("README.md", "本插件不联网", "本地统计只读 SQLite"),
    "CV-54": ("README.md", "共 120 个测试", "全部测试"),
    "CV-76": ("tests/test_x.py", 'h = struct.unpack("<4I", blob)', "h = patch_install.read_header(path)"),
    "CV-77": ("tests/x.test.cjs", 'cp.spawnSync("python3", ["-B", script])', "cp.spawnSync(PY, [\"-B\", script])"),
    "CV-83": ("mobile-relay.cjs", 'const net = require("net")', 'const path = require("path")'),
}
MINI_SYNC_PLUGIN = (
    "FILES = ['a.py', 'b.py']\n"
    "PLUGIN_ONLY_FILES = ()\n"
    "STANDALONE_RUNTIME_FILES = ()\n"
    "PLUGIN_RUNTIME_FILES = ()\n"
    "COLD_FILES = ()\n"
    "RELEASE_PLUGIN_FILES = ()\n"
)


class TreeCase(unittest.TestCase):
    """在临时目录里搭最小仓库样本。"""

    def setUp(self):
        import tempfile
        self._tmp = tempfile.TemporaryDirectory(prefix="zusage-cv-")
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)

    def put(self, rel, text=""):
        p = self.root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
        return p

    def run_only(self, *rule_ids):
        return cc.run_all(str(self.root), only=set(rule_ids) or None)[0]


class RuleTableTests(unittest.TestCase):
    def test_rule_ids_are_unique_and_documented(self):
        ids = cc.all_rule_ids()
        self.assertEqual(len(ids), len(set(ids)))
        for rule in cc.RULES:
            with self.subTest(rule=rule["id"]):
                self.assertRegex(rule["id"], r"^CV-\d\d$")
                self.assertIn(rule["kind"], ("forbid", "max_total", "json_fences"))
                self.assertTrue(rule["globs"] and rule["title"] and rule["origin"], "规则缺 scope／title／origin")
                if rule["kind"] != "json_fences":
                    re.compile(rule["pattern"])
        self.assertEqual(sorted(cc.CUSTOM_IDS), sorted(cc.CUSTOMS))
        self.assertTrue(set(cc.CUSTOM_IDS) <= set(cc.CUSTOM_TITLES), "ast 类检查缺 title")

    def test_every_regex_rule_has_a_sample(self):
        table_ids = {r["id"] for r in cc.RULES if r["kind"] == "forbid"}
        self.assertEqual(table_ids - set(SAMPLES), set(), "新增的 forbid 规则要在 SAMPLES 里补违规／干净样本")
        self.assertEqual(set(SAMPLES) - table_ids, set(), "SAMPLES 里有规则表没有的编号")


class ForbidRuleTests(TreeCase):
    def test_forbidden_sample_is_red_and_clean_sample_is_green(self):
        for rid, (rel, bad, good) in sorted(SAMPLES.items()):
            with self.subTest(rule=rid):
                self.put(rel, bad + "\n")
                hits = [v for v in self.run_only(rid) if v["id"] == rid]
                self.assertEqual(len(hits), 1, "违规样本没有被抓到：%s" % hits)
                self.assertEqual((hits[0]["file"], hits[0]["line"]), (rel, 1))
            self.put(rel, good + "\n")
            self.assertEqual([v for v in self.run_only(rid) if v["id"] == rid], [], "干净样本被误报")

    def test_python3_as_a_fallback_literal_is_forbidden(self):
        # `const PY = process.env.X || 'python3'` 再 execFileSync(PY, …)：字面量不紧挨调用，CV-77 原样式抓不到。
        # Windows 上没有 python3 别名，这类夹具要么整块静默跳过（零覆盖），要么直接 ENOENT 红。
        rel = "tests/x.test.cjs"
        for bad in ("const PY = process.env.ZUSAGE_PYTHON || 'python3';",
                    'const PYTHON = process.env.ZU_PYTHON || "python3";'):
            with self.subTest(bad=bad):
                self.put(rel, bad + "\n")
                self.assertEqual(len(self.run_only("CV-77")), 1, "兜底值写死 python3 必须被抓到")
        for good in ('const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");',
                     "const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON_E2E || (process.platform === 'win32' ? 'python' : 'python3');"):
            with self.subTest(good=good):
                self.put(rel, good + "\n")
                self.assertEqual(self.run_only("CV-77"), [], "平台回退链不得误报")

    def test_comments_are_stripped_before_matching_when_the_rule_says_so(self):
        rule = next(r for r in cc.RULES if r["id"] == "CV-01")
        self.assertTrue(rule.get("strip_comments"))
        self.put("src/overlay/09-x.js", "/* 不得用 window.confirm('x') */\n// window.confirm('y')\nconst url = 'https://example.invalid/a';\n")
        self.assertEqual(self.run_only("CV-01"), [])

    def test_max_total_ratchet_counts_across_files(self):
        self.put("src/overlay/01-a.js", "addEventListener('scroll', f)\n" * 9)
        self.assertEqual(self.run_only("CV-03"), [])
        self.put("src/overlay/01-b.js", "addEventListener('scroll', g)\n")
        hits = self.run_only("CV-03")
        self.assertEqual([(h["id"], h["line"]) for h in hits], [("CV-03", 0)])
        self.assertIn("共 10 处，上限 9", hits[0]["detail"])

    def test_element_as_assert_actual_value_is_a_ratchet(self):
        # CV-70：存量 39 处只许减少。把上限临时压到 0 证明规则抓得到违规写法、且不误报取属性／比长度的干净写法
        rule = next(r for r in cc.RULES if r["id"] == "CV-70")
        saved = rule["limit"]
        rule["limit"] = 0
        try:
            self.put("tests/x.test.cjs", "assert.equal(doc.querySelector('.panel'), null, '查不到面板');\n")
            self.assertEqual([v["id"] for v in self.run_only("CV-70")], ["CV-70"])
            self.put("tests/x.test.cjs", "assert.equal(doc.querySelector('.panel').scrollLeft, 480);\n"
                                         "assert.equal(doc.querySelectorAll('.row').length, 0);\n"
                                         "assert.ok(doc.querySelector('.panel') === null);\n")
            self.assertEqual(self.run_only("CV-70"), [], "取属性／比长度／assert.ok 的写法不该被误报")
        finally:
            rule["limit"] = saved
        self.assertEqual(saved, 39, "上限改动须走评审：这里是存量的登记值")

    def test_sleep_then_assert_is_a_ratchet(self):
        # CV-78：存量只许减少。把上限临时压到 0 证明规则抓得到「固定 sleep 后直接断言」、且不误报轮询与sleep 后不断言的写法
        rule = next(r for r in cc.RULES if r["id"] == "CV-78")
        saved = rule["limit"]
        rule["limit"] = 0
        try:
            self.put("tests/x.test.cjs", "await sleep(30);\n  assert.equal(a, b);\n")
            self.assertEqual([(h["id"], h["line"]) for h in self.run_only("CV-78")], [("CV-78", 0)])
            self.put("tests/x.test.cjs", "await waitFor(() => a === b);\n  assert.equal(a, b);\nawait sleep(30);\nrender();\n")
            self.assertEqual(self.run_only("CV-78"), [], "轮询写法与 sleep 后不断言的写法不该被误报")
        finally:
            rule["limit"] = saved
        self.assertEqual(saved, 70, "上限改动须走评审：这里是存量的登记值（70：#728/#729/#734 合入带来的净新增正条件等待）")

    def test_diag_object_is_assigned_once(self):
        # CV-84：诊断对象必须原地更新。把上限临时压到 0 证明规则抓得到赋值与 delete，且不误报原地改字段、只读取值的写法
        rule = next(r for r in cc.RULES if r["id"] == "CV-84")
        saved = rule["limit"]
        rule["limit"] = 0
        try:
            self.put("src/overlay/00-x.js", "var FATAL = (window.__zusageDiag = { gen: 1 });\n")
            self.assertEqual([(h["id"], h["line"]) for h in self.run_only("CV-84")], [("CV-84", 0)])
            self.put("src/overlay/00-x.js", "window['__zusageDiag'] = {};\ndelete window.__zusageDiag;\n")
            self.assertEqual([v["id"] for v in self.run_only("CV-84")], ["CV-84"])
            self.put("src/overlay/00-x.js", "window.__zusageDiag.gen = 2;\n"
                                           "var d = window.__zusageDiag || (window.__zusageDiagTmp = {});\n"
                                           "if (window.__zusageDiag == null) return;\n")
            self.assertEqual(self.run_only("CV-84"), [], "原地改字段、只读取值、相似名字的赋值不该被误报")
        finally:
            rule["limit"] = saved
        self.assertEqual(saved, 1, "上限改动须走评审：这里是存量的登记值")

    def test_except_files_are_exempt(self):
        self.put("src/overlay/07-a.js", "zuSpeedFaceHtml(fv, true)\n")
        self.assertEqual([v["id"] for v in self.run_only("CV-08")], ["CV-08"])
        self.put("src/overlay/07-a.js", "zuSpeedFaceHtml(fv)\n")
        self.put("src/overlay/11-instance-toolbar-chips.js", "zuSpeedFaceHtml(fv, true)\n")
        self.assertEqual(self.run_only("CV-08"), [])
        self.put("src/quota/00-constants-and-crypto.cjs", "let enc = raw[credKey];\n")
        self.assertEqual(self.run_only("CV-22"), [])
        self.put("src/puller/02-a.cjs", "let enc = raw[credKey];\n")
        self.assertEqual([v["id"] for v in self.run_only("CV-22")], ["CV-22"])

    def test_json_fences_reject_comments_but_keep_urls(self):
        self.put("docs/x.md", "说明\n\n```json\n{\n  // 注释\n  \"a\": \"https://example.invalid/x\"\n}\n```\n\n```json\n{\n  \"url\": \"https://example.invalid/x\"\n}\n```\n")
        hits = self.run_only("CV-50")
        self.assertEqual([(h["id"], h["line"]) for h in hits], [("CV-50", 5)])

    def test_adapter_lookup_allows_the_prefixed_form(self):
        self.put("src/quota/05-a.cjs", "const a = ADAPTER_BY_ID.get(String(st.id).split(':')[0]);\nconst b = ADAPTER_BY_ID.get('custom');\n")
        self.assertEqual(self.run_only("CV-23"), [])


class AstRuleTests(TreeCase):
    def mini(self, extra=None):
        self.put("sync_plugin.py", MINI_SYNC_PLUGIN)
        self.put("a.py", "")
        self.put("b.py", "")
        for rel, text in (extra or {}).items():
            self.put(rel, text)

    def test_py38_syntax_level_is_enforced_for_every_python_file(self):
        self.put("scripts/x.py", "def f():\n    match 1:\n        case 1:\n            pass\n")
        self.put("tests/y.py", "ok = 1\n")
        hits = self.run_only("CV-40")
        self.assertEqual([(h["id"], h["file"]) for h in hits], [("CV-40", "scripts/x.py")])

    def test_distributed_files_may_only_import_stdlib_or_local_modules(self):
        self.mini({"a.py": "import os\nimport requests\nfrom . import x\n"})
        hits = self.run_only("CV-41")
        self.assertEqual([(h["id"], h["detail"]) for h in hits], [("CV-41", "requests")])
        self.put("zusage.py", "")
        self.put("a.py", "import os\nimport json\nimport zusage\n")
        self.assertEqual(self.run_only("CV-41"), [])

    def test_every_rule_records_which_instruction_claims_it_replaced(self):
        # 每条规则都要能追溯它替代了哪条指令条款（台账里的声明编号）：没写 origin 的规则等于来历不明
        ids = [r["id"] for r in cc.RULES] + cc.CUSTOM_IDS
        self.assertEqual(len(set(ids)), len(ids), "规则 id 重复")
        for r in cc.RULES:
            self.assertTrue(str(r.get("origin", "")).strip(), "%s 缺 origin" % r["id"])
        self.assertEqual(sorted(cc.CUSTOM_IDS), sorted(cc.CUSTOM_ORIGINS))

    def test_stdlib_names_fall_back_to_the_stdlib_dir_on_old_interpreters(self):
        by_dir = cc.stdlib_names(use_dir=True)
        self.assertLessEqual({"os", "json", "subprocess", "ast", "importlib", "sys"}, by_dir)
        self.assertNotIn("requests", by_dir)   # site-packages 不在标准库目录枚举里

    def test_distributed_files_must_not_use_bare_tempfile(self):
        self.mini({"b.py": "import tempfile\nd = tempfile.mkdtemp()\n"})
        self.assertEqual([(h["id"], h["file"], h["line"]) for h in self.run_only("CV-43")], [("CV-43", "b.py", 2)])
        self.put("b.py", "from runtime_lock import bounded_tempdir\n")
        self.assertEqual(self.run_only("CV-43"), [])

    def test_system_path_probes_must_be_guarded(self):
        self.mini({"a.py": "def find():\n    p = Path('/Applications/ZCode.app/Contents/Resources/app.asar')\n    return p.is_file()\n"})
        self.assertEqual([h["id"] for h in self.run_only("CV-44")], ["CV-44"])
        # 含换页符 \x0c 与 Unicode 行分隔符 \u2028 时行号切分不得错位漏报；非 UTF-8 编码声明文件在 CV-40 后也不得发生列偏移漏报
        self.put("a.py", "hdr = 'a" + chr(12) + "b\u2028c'\ndef find():\n    p = Path('/Applications/ZCode.app')\n    return p.is_file()\n")
        self.assertEqual([h["id"] for h in self.run_only("CV-44")], ["CV-44"])
        (self.root / "a.py").write_bytes(
            ("# -*- coding: gbk -*-\ndef find():\n    p = Path('/Applications/ZCode.app')\n    _ = '中文'; return p.is_file()\n").encode("gbk")
        )
        self.assertEqual([h["id"] for h in cc.run_all(str(self.root), only=["CV-40", "CV-44"])[0]], ["CV-44"])
        (self.root / "a.py").write_bytes(b"\xef\xbb\xbfimport requests\n")
        self.assertEqual(
            [h["id"] for h in cc.run_all(str(self.root), only=["CV-40", "CV-41"])[0]],
            [h["id"] for h in self.run_only("CV-41")],
        )
        self.put("a.py", "def find():\n    p = Path('/Applications/ZCode.app/Contents/Resources/app.asar')\n    try:\n        return p.is_file()\n    except (OSError, PermissionError):\n        return False\n")
        self.assertEqual(self.run_only("CV-44"), [])
        self.put("a.py", "def find(pi):\n    return _safe_is_file(pi.ASAR)\n")
        self.assertEqual(self.run_only("CV-44"), [])

    def test_test_modules_do_not_import_each_other(self):
        self.put("tests/test_a.py", "from test_b import helper\n")
        self.assertEqual([(h["id"], h["line"]) for h in self.run_only("CV-42")], [("CV-42", 1)])
        self.put("tests/test_a.py", "from tests.helpers.py_test_support import load_module\n")
        self.assertEqual(self.run_only("CV-42"), [])

    def test_subprocess_text_without_encoding_is_a_ratchet(self):
        call = "subprocess.run(['true'], text=True, capture_output=True)\n"
        self.put("tests/test_x.py", "import subprocess\n" + call * cc.TEXT_ENCODING_BASELINE)
        self.assertEqual(self.run_only("CV-45"), [])
        self.put("tests/test_x.py", "import subprocess\n" + call * (cc.TEXT_ENCODING_BASELINE + 1))
        self.assertEqual(len(self.run_only("CV-45")), cc.TEXT_ENCODING_BASELINE + 1)
        self.put("tests/test_x.py", "import subprocess\nsubprocess.run(['true'], text=True, encoding='utf-8')\n")
        self.assertEqual(self.run_only("CV-45"), [])


class RepoFactRuleTests(TreeCase):
    def test_third_party_tool_configs_are_rejected_only_at_root_and_scripts(self):
        self.put("package.json", "{}")
        self.put("scripts/eslint.config.js", "")
        self.put("tests/host/package.json", "{}")
        hits = self.run_only("CV-60")
        self.assertEqual(sorted(h["file"] for h in hits), ["package.json", "scripts/eslint.config.js"])

    def test_ci_workflow_triggers(self):
        self.put(".github/workflows/ci.yml", "name: Tests\non:\n  schedule:\n    - cron: '0 20 * * *'\n  workflow_dispatch:\npermissions: read-all\n")
        self.assertEqual(self.run_only("CV-61"), [])
        self.put(".github/workflows/ci.yml", "name: Tests\non:\n  push:\n  pull_request:\njobs:\n  test:\n")
        self.assertEqual([h["id"] for h in self.run_only("CV-61")], ["CV-61"])
        self.put(".github/workflows/ci.yml", "name: Tests\njobs: {}\n")
        self.assertEqual([h["id"] for h in self.run_only("CV-61")], ["CV-61"])

    def test_gitignore_whitelist_covers_every_zcode_subdir(self):
        self.put(".gitignore", ".zcode/*\n")
        self.put(".zcode/skills/x/SKILL.md", "# x\n")
        subprocess.run(["git", "init", "-q", str(self.root)], check=True)
        self.assertEqual([h["id"] for h in self.run_only("CV-62")], ["CV-62"])
        self.put(".gitignore", ".zcode/*\n!.zcode/skills/\n!.zcode/skills/x/\n")
        self.assertEqual(self.run_only("CV-62"), [])

    def test_manifest_facts(self):
        def tree(market_registered, hot):
            plugin_only = (("market-engine.cjs",) if market_registered else ())
            self.put("sync_plugin.py", MINI_SYNC_PLUGIN.replace("PLUGIN_ONLY_FILES = ()", "PLUGIN_ONLY_FILES = " + repr(plugin_only)))
            self.put("inject-main.cjs", "const HOT_MAIN_MODULES = [%s];\n" % ", ".join("'%s'" % h for h in hot))
        tree(True, ["plugin-storage.cjs"])
        self.assertEqual(self.run_only("CV-63"), [])
        tree(False, ["inject-main.cjs"])
        self.assertEqual(sorted(h["detail"] for h in self.run_only("CV-63")), sorted(["market-engine.cjs 应登记在 PLUGIN_ONLY_FILES", "inject-main.cjs 是冷文件，不得进热换清单"]))
        # QA 脚本、直接维护的插件文件、运行目录清单都容不下不该分发的东西
        registered = MINI_SYNC_PLUGIN.replace("PLUGIN_ONLY_FILES = ()", "PLUGIN_ONLY_FILES = ('market-engine.cjs',)")
        self.put("sync_plugin.py", registered.replace("FILES = ['a.py', 'b.py']", "FILES = ['a.py', 'b.py', 'resmon_live_accept.cjs', 'commands/usage.md']").replace(
            "STANDALONE_RUNTIME_FILES = ()", "STANDALONE_RUNTIME_FILES = ('market-engine.cjs',)"))
        self.put("inject-main.cjs", "const HOT_MAIN_MODULES = ['plugin-storage.cjs'];\n")
        self.assertEqual(sorted(h["detail"] for h in self.run_only("CV-63")), sorted([
            "resmon_live_accept.cjs 是 QA 脚本，不得进分发清单", "commands/usage.md 是直接维护的插件文件，不得进 FILES",
            "market-engine.cjs 不得进 STANDALONE_RUNTIME_FILES"]))

    def test_nested_agents_md_retired_entries_and_tracked_artifacts(self):
        self.put("AGENTS.md", "# root\n")
        self.put("src/overlay/AGENTS.md", "# shadow\n")
        self.put("mobile_relay_patch.py", "# back\n")
        self.assertEqual(sorted((h["id"], h["file"]) for h in self.run_only("CV-65", "CV-67")), [("CV-65", "src/overlay/AGENTS.md"), ("CV-67", "mobile_relay_patch.py")])
        (self.root / "src/overlay/AGENTS.md").unlink()
        (self.root / "mobile_relay_patch.py").unlink()
        self.assertEqual(self.run_only("CV-65", "CV-67"), [])
        subprocess.run(["git", "init", "-q", str(self.root)], check=True)
        subprocess.run(["git", "-C", str(self.root), "config", "core.autocrlf", "false"], check=True)
        self.put("dist/x.user.js", "// built\n")
        self.put("zusage-mobile.user.js", "// built\n")
        subprocess.run(["git", "-C", str(self.root), "add", "-A"], check=True)
        self.assertEqual(sorted(h["file"] for h in self.run_only("CV-66")), ["dist/x.user.js", "zusage-mobile.user.js"])

    def test_plugin_identities_agree_across_manifests_and_marketplace(self):
        base = "plugins/zcode-token-usage-statusbar/"
        good = json.dumps({"name": "zcode-token-usage-statusbar", "version": "1.0.0"})
        self.put(base + ".zcode-plugin/plugin.json", good)
        self.put(base + ".claude-plugin/plugin.json", good)
        self.put("marketplace.json", json.dumps({"name": "m", "plugins": [{"name": "zcode-token-usage-statusbar", "version": "1.0.0"}]}))
        self.assertEqual(self.run_only("CV-64"), [])
        self.put(base + ".claude-plugin/plugin.json", json.dumps({"name": "zcode-token-usage-statusbar", "version": "1.0.1"}))
        self.assertEqual([h["detail"] for h in self.run_only("CV-64")], ["版本不一致：1.0.0、1.0.1"])

    def test_plugin_mirrors_match_root_bytes(self):
        # CV-85：sync_plugin.FILES 的根文件与 plugins/ 镜像必须字节一致——只动根文件不跑
        # sync_plugin 的 PR 会把镜像漂移带进 main（#807 只改根 patch_install.py 漏同步镜像实证）。
        # FILES 里另一项 b.py 不落盘：根文件缺失归 sync_plugin --check 的「根文件缺失」管，这里不误报。
        self.put("sync_plugin.py", MINI_SYNC_PLUGIN)
        self.put("a.py", "x = 1\n")
        self.put("plugins/zcode-token-usage-statusbar/a.py", "x = 1\n")
        self.assertEqual(self.run_only("CV-85"), [])
        self.put("a.py", "x = 2\n")   # 根文件先行改动、镜像没跟上＝#807 的形态
        hits = self.run_only("CV-85")
        self.assertEqual([(h["id"], h["file"]) for h in hits], [("CV-85", "plugins/zcode-token-usage-statusbar/a.py")])
        self.assertIn("跑 python3 sync_plugin.py", hits[0]["detail"])
        (self.root / "plugins/zcode-token-usage-statusbar/a.py").unlink()   # 镜像缺失同样是漂移
        self.assertEqual([h["detail"] for h in self.run_only("CV-85")], ["插件镜像缺失（根文件 a.py 在册）：跑 python3 sync_plugin.py"])


PET_DEPS = """      deps: (() => {
        const d = {
          chatModels: () => { try { return modelPuller.chatModelCandidates(); } catch (e) { return []; } },
          now: Date.now,
        };
        return d;
      })(),
"""


class AuditRuleTests(TreeCase):
    """第二批「把文字变代码」：每条规则都要证明违规样本必红、干净样本必绿。"""

    def test_rename_suspect_phrases_must_be_throw_texts(self):
        # CV-68：改名探测靠文案匹配，RENAME_SUSPECT 的每一支都得是 plugin-release.cjs 的报错原文
        upd = "const RENAME_SUSPECT = /资产来源或大小无效|清单下载源与注册仓库或版本不一致/;\n"
        rel = "throw new Error('GitHub Release 资产来源或大小无效');\nthrow new Error('GitHub 渠道清单下载源与注册仓库或版本不一致');\n"
        self.put("plugin-updater.cjs", upd)
        self.put("plugin-release.cjs", rel)
        self.put("plugins/zcode-token-usage-statusbar/plugin-updater.cjs", upd)
        self.put("plugins/zcode-token-usage-statusbar/plugin-release.cjs", rel)
        self.assertEqual(self.run_only("CV-68"), [])
        self.put("plugin-release.cjs", rel.replace("资产来源或大小无效", "资产来源或大小有误"))
        hits = self.run_only("CV-68")
        self.assertEqual([(h["id"], h["file"]) for h in hits], [("CV-68", "plugin-updater.cjs")])
        self.assertIn("资产来源或大小无效", hits[0]["detail"])
        self.put("plugin-release.cjs", rel)
        self.put("plugins/zcode-token-usage-statusbar/plugin-updater.cjs", "const OTHER = 1;\n")
        self.assertEqual([h["detail"] for h in self.run_only("CV-68")], ["找不到 RENAME_SUSPECT 定义"])

    def test_pet_deps_block_takes_the_chat_model_whitelist(self):
        # CV-69：宠物聊天的可用模型通道是同步零联网的 chatModelCandidates
        self.put("inject-main.cjs", "function initPet(lib) {\n  lib.init({\n    log,\n" + PET_DEPS + "  });\n}\n")
        self.assertEqual(self.run_only("CV-69"), [])
        self.put("inject-main.cjs", PET_DEPS.replace("modelPuller.chatModelCandidates()", "await modelPuller.listEnhanceModels()"))
        hits = self.run_only("CV-69")
        self.assertEqual([h["detail"] for h in hits], ["chatModels 没有取 modelPuller.chatModelCandidates", "装配段里出现了 listEnhanceModels"])
        self.put("inject-main.cjs", "deps: (() => ({ now: Date.now }))(),\n")
        self.assertIn("应恰好 1 处", self.run_only("CV-69")[0]["detail"])

    def test_markdown_anchors_must_match_a_heading(self):
        # CV-71：改标题前先查反向引用——仓库内 <文件>.md#锚点 必须能在目标文件里找到
        self.put("docs/target.md", "# 概览\n\n## 远程会话\n\n## 概览\n\n<a id=\"legacy\"></a>\n")
        self.put("README.md", "[a](docs/target.md#远程会话) [b](docs/target.md#概览-1) [c](docs/target.md#legacy) "
                              "[d](#本地) [e](https://example.invalid/x.md#y)\n")
        self.put("docs/ui/x.md", "[f](../target.md#远程会话)\n")
        self.assertEqual(self.run_only("CV-71"), [])
        self.put("README.md", "[a](docs/target.md#远程会话) [b](docs/target.md#远端会话)\n")
        hits = self.run_only("CV-71")
        self.assertEqual([(h["file"], h["line"], h["detail"]) for h in hits],
                         [("README.md", 1, "docs/target.md 里没有锚点「远端会话」")])

    def test_quota_helpers_stay_in_the_desktop_snapshot(self):
        # CV-72：额度与 SCNet 估算只进桌面快照链，MCP／CLI 报表（render_*）不带
        base = "def _scnet_estimate(con):\n    return None\n\n\ndef _provider_fallback(con):\n    return \"\"\n\n\n"
        self.put("zusage.py", base + "def snapshot(force_sid=\"\"):\n    return {\"scnet_estimate\": _scnet_estimate(con)}\n"
                  "\n\ndef render_today(con):\n    return \"today\"\n")
        self.assertEqual(self.run_only("CV-72"), [])
        self.put("zusage.py", base + "def snapshot(force_sid=\"\"):\n    return {\"provider_fallback\": _provider_fallback(con)}\n"
                  "\n\ndef render_today(con):\n    return \"scnet %s\" % _scnet_estimate(con)\n")
        hits = self.run_only("CV-72")
        self.assertEqual([(h["line"], h["detail"]) for h in hits],
                         [(14, "_scnet_estimate() 只许桌面快照（snapshot）调用，render_today() 里出现了调用")])

    def test_quota_adapter_ids_match_the_support_audit_table(self):
        # CV-73：新增适配器必须同步登记 docs/quota-support-audit.md，表里也不留已删除的适配器
        self.put("src/quota/03-plan.cjs", "const ADAPTERS = [];\nfor (const fam of [\"bigmodel\", \"zai\"]) {\n  ADAPTERS.push({\n    id: fam, tier: 1,\n  });\n}\n"
                                           "ADAPTERS.push({\n  id: \"zcode-start\",\n  detect() {},\n});\n")
        table = "# 额度支持审计矩阵\n\n## 结论\n\n## 适配器等级\n\n| 适配器 id | tier |\n|---|---|\n| `bigmodel` / `zai` | verified |\n| `zcode-start` | verified |\n\n## 实装矩阵\n| `ghost` |\n"
        self.put("docs/quota-support-audit.md", table)
        self.assertEqual(self.run_only("CV-73"), [])
        self.put("docs/quota-support-audit.md", table.replace("| `zcode-start` | verified |\n", "").replace("| `bigmodel` / `zai` |", "| `bigmodel` |"))
        self.assertEqual(sorted(h["detail"] for h in self.run_only("CV-73")),
                         ["适配器「zai」没有登记在适配器表里", "适配器「zcode-start」没有登记在适配器表里"])

    def test_plan_version_is_never_a_branch_condition(self):
        # CV-74：套餐 version 只透传给展示，不按它写计费差异或特判
        good = ("function norm(s) {\n  return { version: typeof s.version === \"string\" ? s.version.slice(0, 8) : \"\", has: s.version != null };\n}\n")
        self.put("src/quota/01-normalizers.cjs", good)
        self.assertEqual(self.run_only("CV-74"), [])
        for bad in ('if (plan.version === 2) rate = 0.5;\n', 'x = "pro" === p.version;\n', "switch (p.version) { case 2: break; }\n"):
            self.put("src/quota/01-normalizers.cjs", good + bad)
            self.assertEqual([v["id"] for v in self.run_only("CV-74")], ["CV-74"], bad)


    def test_markdown_link_targets_must_exist(self):
        # CV-75：相对链接的目标文件或目录必须存在；网址、同页锚点、占位符写法与围栏代码块里的示例不管
        self.put("docs/b.md", "# b\n")
        self.put("docs/sub/c.json", "{}\n")
        good = ("[file](b.md#x) [dir](sub/) [up](/docs/b.md) [enc](b%2Emd) [url](https://x.invalid/nope.md) "
                "[anchor](#y) [ph](<name>.md)\n\n```md\n[x](fenced-example.md)\n```\n")
        self.put("docs/a.md", good)
        self.assertEqual(self.run_only("CV-75"), [])
        for bad in ("[d](missing.md)", "[d2](sub/missing.json)"):
            self.put("docs/a.md", good + bad + "\n")
            found = self.run_only("CV-75")
            self.assertEqual([(v["id"], v["file"], v["line"]) for v in found], [("CV-75", "docs/a.md", 6)], bad)
            self.assertIn("missing", found[0]["detail"])

    def test_settings_guard_selector_is_the_three_layer_union(self):
        # CV-79：设置页冒条排除标记是三层并集，同一语句里缺任何一层都红
        good = ('const SEL = \'[data-testid="settings-page"],[data-settings-content-frame],[data-settings-panel-frame]\';\n'
                'var inSettings = (el) => el.closest(\'[data-testid="settings-page"], [data-settings-content-frame], [data-settings-panel-frame]\');\n')
        self.put("src/overlay/12-instance-mount-and-boot.js", good)
        self.assertEqual(self.run_only("CV-79"), [])
        self.put("src/overlay/12-instance-mount-and-boot.js",
                 good + 'var LEAK = el.closest(\'[data-settings-content-frame],[data-settings-panel-frame]\');\n')
        self.assertEqual([(h["id"], h["line"], h["detail"]) for h in self.run_only("CV-79")], [("CV-79", 3, "三层并集缺层")])

    def test_pill_theme_fixture_never_overwrites_userprofile_on_win32(self):
        # CV-80：Windows 上覆写 USERPROFILE 会让 Chrome 拒绝远程调试——赋值必须带 win32 分支保护
        good = "if (process.platform !== 'win32') Object.assign(env, { HOME: tmp, USERPROFILE: tmp });\n"
        self.put("tests/helpers/pill-theme-fixture.cjs", good)
        self.assertEqual(self.run_only("CV-80"), [])
        self.put("tests/helpers/pill-theme-fixture.cjs", good + "env.USERPROFILE = tmp;\n")
        self.assertEqual([(h["file"], h["line"]) for h in self.run_only("CV-80")], [("tests/helpers/pill-theme-fixture.cjs", 2)])

    def test_in_process_serve_tests_stub_the_pricing_refresh(self):
        # CV-81：进程内跑 serve 的测试模块必须把 start_refresh 打成空操作，否则真请求 models.dev 并写 pricing-cache.json
        self.put("tests/test_x.py", "def setUpModule():\n    token_pricing.start_refresh = lambda *a, **k: None\n\n\ndef test_x():\n    zusage.serve()\n")
        self.assertEqual(self.run_only("CV-81"), [])
        self.put("tests/test_x.py", "def test_x():\n    zusage.main([\"serve\"])\n")
        self.assertEqual([(h["file"], h["line"]) for h in self.run_only("CV-81")], [("tests/test_x.py", 2)])
        self.put("tests/test_x.py", "def test_x():\n    cp.run([sys.executable, \"zusage.py\", \"serve\"])\n")
        self.assertEqual(self.run_only("CV-81"), [], "子进程形态不起进程内的价表线程，不受限")

    def test_hand_sliced_artifact_readers_are_a_ratchet(self):
        # CV-82：读产物又手写切片的测试文件数只许减少；helper 自身与用了 helper 的文件不算
        saved = cc.HAND_SLICE_FILES_LIMIT
        cc.HAND_SLICE_FILES_LIMIT = 1
        try:
            self.put("tests/helpers/overlay-extract.cjs", "const src = read('overlay.js');\nmodule.exports = src.slice(1);\n")
            self.put("tests/a.test.cjs", "const src = fs.readFileSync('overlay.js');\nconst cut = src.slice(src.indexOf('function a'), 9);\n")
            self.assertEqual(self.run_only("CV-82"), [])
            self.put("tests/b.test.cjs", "const { sliceInject } = require('./helpers/overlay-extract.cjs');\nconst fn = sliceInject('x').slice(0, 1);\n")
            self.assertEqual(self.run_only("CV-82"), [], "用了 helper 的文件不算")
            self.put("tests/c.test.cjs", "const src = fs.readFileSync('inject-main.cjs', 'utf8');\nconst at = src.indexOf('function init');\n")
            self.assertEqual([(h["id"], h["line"], h["detail"]) for h in self.run_only("CV-82")], [("CV-82", 0, "共 2 个文件，上限 1")])
        finally:
            cc.HAND_SLICE_FILES_LIMIT = saved
        self.assertEqual(saved, 39, "上限改动须走评审：这里是存量的登记值")


class HelperTests(unittest.TestCase):
    def test_glob_star_does_not_cross_directories_but_double_star_does(self):
        self.assertTrue(cc.glob_match("src/overlay/07-a.js", "src/overlay/*.js"))
        self.assertFalse(cc.glob_match("src/overlay/x/07-a.js", "src/overlay/*.js"))
        self.assertTrue(cc.glob_match("docs/a/b.md", "docs/**/*.md"))
        self.assertTrue(cc.glob_match("docs/a.md", "docs/**/*.md"))
        self.assertTrue(cc.glob_match("scripts/package.json", "scripts/*.json"))

    def test_strip_js_comments_keeps_line_numbers_and_urls(self):
        src = "a(); /* c */ b();\n// note\nconst u = 'https://x.invalid/a'; // tail\nc;\n"
        out = cc.strip_js_comments(src)
        self.assertEqual(out.count("\n"), src.count("\n"))
        self.assertNotIn("c */ b", out)
        self.assertIn("b();", out)
        self.assertIn("https://x.invalid/a", out)
        self.assertNotIn("tail", out)


class CliTests(unittest.TestCase):
    def run_cli(self, *argv):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(io.StringIO()):
            code = cc.main(list(argv))
        return code, buf.getvalue()

    def test_list_prints_every_rule_id(self):
        code, out = self.run_cli("--list")
        self.assertEqual(code, 0)
        self.assertEqual(out.split(), cc.all_rule_ids())

    def test_unknown_rule_id_is_a_usage_error(self):
        code, out = self.run_cli("--only", "CV-99")
        self.assertEqual(code, 2)
        self.assertEqual(out, "")

    def test_exit_code_and_summary_line_follow_violations(self):
        import tempfile
        with tempfile.TemporaryDirectory(prefix="zusage-cv-cli-") as tmp:
            (Path(tmp) / "README.md").write_text("本插件不联网\n", encoding="utf-8")
            code, out = self.run_cli("--root", tmp, "--only", "CV-53")
            self.assertEqual(code, 1)
            self.assertEqual(out.splitlines()[0], "CV-53 README.md:1: 宣传面不笼统宣称不联网，网络边界按链路分项写（不联网）")
            self.assertTrue(out.splitlines()[-1].startswith("check_conventions: 1 violation(s), 1 rule(s)"))
            (Path(tmp) / "README.md").write_text("本地统计只读 SQLite\n", encoding="utf-8")
            code, out = self.run_cli("--root", tmp, "--only", "CV-53")
            self.assertEqual(code, 0)
            self.assertIn("0 violation(s)", out)


class RepoRatchetTests(unittest.TestCase):
    def test_repository_has_no_convention_violations(self):
        violations, notes = cc.run_all(str(REPO))
        self.assertEqual(violations, [], "源码约定被破坏：\n" + "\n".join("%(id)s %(file)s:%(line)s %(title)s（%(detail)s）" % v for v in violations))
        self.assertEqual([n for n in notes if "跳过" in n], [], "有检查在仓库里被跳过了：%s" % notes)

    def test_script_is_py38_syntax_clean(self):
        import ast
        ast.parse((REPO / "scripts" / "check_conventions.py").read_bytes(), feature_version=(3, 8))


if __name__ == "__main__":
    unittest.main()
