# -*- coding: utf-8 -*-
"""scripts/check_brand_identity.py 的正向与变异（负向）验证。

全部用例在 runtime_lock.bounded_tempdir/临时目录里构造合成迷你仓（git init + add），
不碰真实 ~/.zcode、不联网、不写仓库 dist/。变异用例逐项改坏一个身份面，
断言检查器必须红且指出该面；白名单用例断言「按用途豁免」不吞掉新文件的残留。
另有一条真树冒烟：以 repo_identity 当前值全树检查必须绿（改名日翻转后依然绿，
因为期望值取自常量模块本身）。
"""
import json
import re
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

checker = load_module("check_brand_identity_test", ROOT / "scripts" / "check_brand_identity.py")
repo_identity = load_module("repo_identity_for_brand_test", ROOT / "scripts" / "repo_identity.py")

OLD_REPO = checker.OLD_REPO
NEW_REPO = checker.NEW_REPO
PLUGIN = checker.PLUGIN


def write(root, rel, text):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))
    return path


def mini_tree(base, repo, brand=None):
    """构造一份身份自洽的迷你仓；brand 控制显示品牌文案（默认按 repo 推导）。"""
    exp = checker.build_expectations(repo)
    display = brand or exp["brand"]
    plugin_json = json.dumps({
        "name": PLUGIN, "version": "1.2.3", "commands": "commands", "skills": "skills",
        "homepage": exp["github_url"], "repository": exp["github_url"],
        "packageLayout": {"schemaVersion": 1, "files": ["marketplace.json"]}}, indent=1)
    write(base, "scripts/repo_identity.py",
          f'GITHUB_REPOSITORY = "{repo}"\n'
          f'RELEASES_LATEST_BASE = "https://github.com/" + GITHUB_REPOSITORY + "/releases/latest/download/"\n')
    write(base, "scripts/build_mobile_userscript.py",
          "import importlib.util\n"
          "from pathlib import Path\n"
          '_spec = importlib.util.spec_from_file_location("_ri", Path(__file__).with_name("repo_identity.py"))\n'
          "RELEASE_NAME = \"zusage-mobile.user.js\"\n"
          "ASSET_BASE = _repo_identity.RELEASES_LATEST_BASE\n")
    write(base, "scripts/build_skill_asset.py",
          "import importlib.util\n"
          "REPOSITORY = _repo_identity.GITHUB_REPOSITORY\n")
    write(base, "skill/bootstrap/skill-bootstrap.py",
          f"NAME='zcode-statusbar-install'; REPO='{repo}'; MAX=1024*1024\n")
    write(base, "skill/zcode-statusbar-install/references/release.json", json.dumps(
        {"schemaVersion": 1, "name": "zcode-statusbar-install", "repository": repo,
         "version": "1.0.0"}))
    for rel in ("plugins/" + PLUGIN + "/.zcode-plugin/plugin.json",
                "plugins/" + PLUGIN + "/.claude-plugin/plugin.json"):
        write(base, rel, plugin_json)
    write(base, "marketplace.json", json.dumps({
        "name": checker.MARKET, "owner": {"url": "https://github.com/ByteRax"},
        "plugins": [{"name": PLUGIN, "version": "1.2.3", "source": "./plugins/" + PLUGIN,
                     "icon": exp["icon"]}]}, indent=1) + "\n")
    write(base, "src/mobile/00-meta.js",
          "// ==UserScript==\n"
          f"// @downloadURL  {exp['releases_base']}zusage-mobile.user.js\n"
          f"// @updateURL    {exp['releases_base']}zusage-mobile.user.js\n"
          "// ==/UserScript==\n")
    write(base, "plugin-release.cjs",
          f'const GITHUB_UPSTREAM_REPOSITORY = "{repo}";\n')
    write(base, "plugin-updater.cjs",
          f'const PLUGIN_ID = "{checker.PLUGIN_ID}";\n'
          f'const GITCODE_MIRROR_HINT = "https://gitcode.com/{checker.GITCODE_REPO}";\n')
    write(base, "plugins/" + PLUGIN + "/community-github.cjs",
          f'const REPO_OWNER = "{exp["owner"]}";\n'
          f'const REPO_NAME = "{repo.split("/")[1]}";\n')
    write(base, "plugins/" + PLUGIN + "/community-write.cjs",
          f'const REPO_ISSUES_ARG = "repos/{repo}/issues";\n'
          f'const ISSUE_URL_PREFIX = "{exp["github_url"]}/issues/";\n')
    # 品牌文案面（含一条谱系注释，谱系行不得触发品牌残留）
    write(base, "README.md",
          f"# {display} Toolkit\n"
          "<!-- RaxBox Foundation 内部谱系注释：不属显示品牌 -->\n")
    return base


def git_init(root):
    for argv in (["init"], ["add", "-A"]):
        subprocess.run(["git", "-C", str(root)] + argv, check=True, capture_output=True)


def run_checker(root, repo, *extra):
    return subprocess.run(
        [sys.executable, "-B", str(ROOT / "scripts" / "check_brand_identity.py"),
         "--repo", repo, "--root", str(root), *extra],
        capture_output=True, text=True)


class BrandIdentityMiniTreeTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="zusage-brand-identity-test-")
        self.base = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def test_self_consistent_old_tree_passes(self):
        root = mini_tree(self.base / "old", OLD_REPO)
        git_init(root)
        done = run_checker(root, OLD_REPO)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)

    def test_flipped_tree_passes_new_and_rejects_old(self):
        root = mini_tree(self.base / "new", NEW_REPO, brand=checker.NEW_BRAND)
        git_init(root)
        self.assertEqual(run_checker(root, NEW_REPO).returncode, 0)
        done = run_checker(root, OLD_REPO)
        self.assertEqual(done.returncode, 1)
        self.assertIn("repo_identity", done.stdout)

    def test_mutation_plugin_json_homepage(self):
        root = mini_tree(self.base / "m1", OLD_REPO)
        write(root, "plugins/" + PLUGIN + "/.zcode-plugin/plugin.json",
              (root / "plugins" / PLUGIN / ".zcode-plugin" / "plugin.json").read_text()
              .replace("https://github.com/" + OLD_REPO, "https://github.com/ByteRax/stale"))
        git_init(root)
        done = run_checker(root, OLD_REPO)
        self.assertEqual(done.returncode, 1)
        self.assertIn("plugin.json", done.stdout)

    def test_mutation_marketplace_icon(self):
        root = mini_tree(self.base / "m2", OLD_REPO)
        doc = json.loads((root / "marketplace.json").read_text())
        doc["plugins"][0]["icon"] = ("https://cdn.jsdelivr.net/gh/ByteRax/stale@main/docs/promo/icon.webp")
        write(root, "marketplace.json", json.dumps(doc))
        git_init(root)
        done = run_checker(root, OLD_REPO)
        self.assertEqual(done.returncode, 1)
        self.assertIn("marketplace.json:icon", done.stdout)

    def test_mutation_meta_update_url(self):
        root = mini_tree(self.base / "m3", OLD_REPO)
        write(root, "src/mobile/00-meta.js",
              "// ==UserScript==\n"
              f"// @downloadURL  {checker.build_expectations(OLD_REPO)['releases_base']}zusage-mobile.user.js\n"
              "// @updateURL    https://github.com/ByteRax/stale/releases/latest/download/zusage-mobile.user.js\n"
              "// ==/UserScript==\n")
        git_init(root)
        done = run_checker(root, OLD_REPO)
        self.assertEqual(done.returncode, 1)
        self.assertIn("00-meta.js", done.stdout)

    def test_mutation_skill_bootstrap_repo(self):
        root = mini_tree(self.base / "m4", OLD_REPO)
        write(root, "skill/bootstrap/skill-bootstrap.py",
              f"NAME='zcode-statusbar-install'; REPO='{NEW_REPO}'; MAX=1024*1024\n")
        git_init(root)
        done = run_checker(root, OLD_REPO)
        self.assertEqual(done.returncode, 1)
        self.assertIn("skill-bootstrap", done.stdout)

    def test_mutation_release_json_repository(self):
        root = mini_tree(self.base / "m5", OLD_REPO)
        write(root, "skill/zcode-statusbar-install/references/release.json", json.dumps(
            {"schemaVersion": 1, "name": "zcode-statusbar-install",
             "repository": NEW_REPO, "version": "1.0.0"}))
        git_init(root)
        done = run_checker(root, OLD_REPO)
        self.assertEqual(done.returncode, 1)
        self.assertIn("release.json", done.stdout)

    def test_mutation_repo_identity_value_disagrees_with_flag(self):
        root = mini_tree(self.base / "m6", OLD_REPO)
        git_init(root)
        done = run_checker(root, NEW_REPO)
        self.assertEqual(done.returncode, 1)
        self.assertIn("GITHUB_REPOSITORY", done.stdout)

    def test_repo_identity_must_equal_not_contain_the_expected_name(self):
        """单点常量与目标身份是逐字相等，不是包含：去掉 owner 的仓名、外面再套一层 owner 的全名，
        都是期望值的子串／超串，也必须红（防把 == 弱化成 in）。"""
        for tag, value in (("sub", PLUGIN), ("super", "someone-else/" + OLD_REPO)):
            with self.subTest(tag=tag):
                root = mini_tree(self.base / ("m6-" + tag), OLD_REPO)
                write(root, "scripts/repo_identity.py",
                      f'GITHUB_REPOSITORY = "{value}"\n'
                      'RELEASES_LATEST_BASE = "https://github.com/" + GITHUB_REPOSITORY + "/releases/latest/download/"\n')
                git_init(root)
                done = run_checker(root, OLD_REPO)
                self.assertEqual(done.returncode, 1, done.stdout[-600:])
                self.assertIn("GITHUB_REPOSITORY", done.stdout)

    def test_residue_new_file_with_other_full_name_is_flagged(self):
        root = mini_tree(self.base / "m7", OLD_REPO)
        write(root, "tests/extra-surface.test.cjs",
              f'const X = "https://github.com/{NEW_REPO}/releases/latest/download/";\n')
        git_init(root)
        done = run_checker(root, OLD_REPO)
        self.assertEqual(done.returncode, 1)
        self.assertIn("extra-surface", done.stdout)
        self.assertIn("repo:full", done.stdout)

    def test_residue_case_variant_is_flagged(self):
        root = mini_tree(self.base / "m8", OLD_REPO)
        write(root, "tests/case-variant.test.cjs",
              'const U = "https://github.com/bytERAX/RaXBox/releases/latest/download/x";\n')
        git_init(root)
        done = run_checker(root, OLD_REPO)
        self.assertEqual(done.returncode, 1)
        self.assertIn("case-variant", done.stdout)

    def test_brand_copy_on_readme_is_flagged_but_lineage_comment_is_not(self):
        root = mini_tree(self.base / "m9", OLD_REPO)
        write(root, "README.md",
              f"# {checker.OLD_BRAND} Toolkit\n"
              "新版本更名 RaxBox 重新出发。\n"
              "<!-- RaxBox Foundation 内部谱系注释 -->\n")
        git_init(root)
        done = run_checker(root, OLD_REPO)
        self.assertEqual(done.returncode, 1)
        self.assertIn("brand:RaxBox", done.stdout)
        self.assertNotIn("谱系注释 -->", done.stdout.split("brand:RaxBox")[0])

    def test_allowlist_fixture_file_keeps_old_name_under_new_target(self):
        root = mini_tree(self.base / "m10", NEW_REPO, brand=checker.NEW_BRAND)
        write(root, "tests/plugin-release.test.cjs",
              f'const OLD_REPO = "{OLD_REPO}", NEW_REPO = "ByteRax/zcode-speed-bar";\n')
        git_init(root)
        done = run_checker(root, NEW_REPO)
        self.assertEqual(done.returncode, 0, done.stdout)
        self.assertNotIn("plugin-release.test.cjs", done.stdout)

    def test_allowlist_line_regex_is_load_bearing_for_write_endpoints(self):
        # A10 XM11（P2-3）：双名规则的行正则必须承重——A 形态（规则存在）下，community-write.cjs 里
        # 「写端点仍是旧全名」的那一行不得因规则存在而被放行；只有提到新名词元 RaxBox 的行才豁免。
        # B 形态（翻转后规则已按设计删除）下则任何 community-write 行都不得被放行。两种形态都钉住。
        endpoint_old = f'const REPO_ISSUES_ARG = "repos/{OLD_REPO}/issues";'
        comment_new = "/* 只读解析双名：ByteRax/zcode-token-usage-statusbar → ByteRax/RaxBox（owner 不变） */"
        rules = [r for r in checker.ALLOWLIST if "community-write\\.cjs" in r[0]]   # 只认路径正则点名该文件的规则（排除 \A 兜底规则）
        if rules:
            _, purpose, line_re = rules[0]
            self.assertIsNotNone(line_re, "双名规则必须带行正则（整文件放行会吞掉旧名写端点残留）")
            self.assertIsNone(checker.allow("community-write.cjs", endpoint_old), "旧名写端点行不得被双名规则放行")
            self.assertIsNotNone(checker.allow("community-write.cjs", comment_new))
            root = mini_tree(self.base / "m11", NEW_REPO, brand=checker.NEW_BRAND)
            write(root, "community-write.cjs", comment_new + "\n" + endpoint_old + "\n")
            git_init(root)
            done = run_checker(root, NEW_REPO)
            self.assertNotEqual(done.returncode, 0, "旧名写端点行必须被报出，不能被双名规则吞掉")
            flagged = [ln for ln in done.stdout.splitlines() if "community-write.cjs" in ln]
            self.assertTrue(any("REPO_ISSUES_ARG" in ln for ln in flagged), flagged)
            self.assertFalse(any("只读解析双名" in ln for ln in flagged), "含新名词元的注释行按设计放行，不应被报")
        else:
            self.assertIsNone(checker.allow("community-write.cjs", comment_new), "规则已删除：不得放行任何 community-write 行")
            self.assertIsNone(checker.allow("community-write.cjs", endpoint_old))

    def test_invalid_repo_argument(self):
        root = mini_tree(self.base / "m11", OLD_REPO)
        git_init(root)
        self.assertEqual(run_checker(root, "ByteRax").returncode, 2)
        self.assertEqual(run_checker(root, "ByteRax/a b").returncode, 2)


class BrandArtifactTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="zusage-brand-artifact-test-")
        self.base = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)
        self.root = mini_tree(self.base / "tree", OLD_REPO)
        git_init(self.root)

    def make_zip(self, path, repo):
        exp = checker.build_expectations(repo)
        plugin_json = json.dumps({
            "name": PLUGIN, "version": "1.2.3",
            "homepage": exp["github_url"], "repository": exp["github_url"],
            "packageLayout": {"schemaVersion": 1,
                              "files": ["marketplace.json",
                                        "plugins/" + PLUGIN + "/.zcode-plugin/plugin.json",
                                        "plugins/" + PLUGIN + "/.claude-plugin/plugin.json"]}})
        with zipfile.ZipFile(path, "w") as z:
            z.writestr("marketplace.json", json.dumps(
                {"name": checker.MARKET, "plugins": [
                    {"name": PLUGIN, "version": "1.2.3", "source": "./plugins/" + PLUGIN,
                     "icon": exp["icon"]}]}))
            for rel in ("plugins/" + PLUGIN + "/.zcode-plugin/plugin.json",
                        "plugins/" + PLUGIN + "/.claude-plugin/plugin.json"):
                z.writestr(rel, plugin_json)

    def make_manifest(self, path, repo, zip_path=None, sha256="x"):
        exp = checker.build_expectations(repo)
        write(self.base, path.name, json.dumps(
            {"schemaVersion": 1, "repository": repo, "version": "1.2.3", "tag": "v1.2.3",
             "pluginId": checker.PLUGIN_ID,
             "asset": {"name": f"{PLUGIN}-v1.2.3.zip", "size": 1, "sha256": sha256}}))

    def make_userscript(self, path, repo):
        exp = checker.build_expectations(repo)
        write(self.base, path.name,
              "// ==UserScript==\n"
              f"// @name         ZCode 用量状态条（远控中继接收端）\n"
              "// @namespace   zusage-mobile\n"
              "// @version     1.2.3\n"
              f"// @downloadURL  {exp['releases_base']}{path.name}\n"
              f"// @updateURL    {exp['releases_base']}{path.name}\n"
              "// ==/UserScript==\n")

    def test_consistent_artifacts_pass(self):
        import hashlib
        self.make_zip(self.base / "good.zip", OLD_REPO)
        digest = hashlib.sha256((self.base / "good.zip").read_bytes()).hexdigest()
        self.make_manifest(self.base / "good.manifest.json", OLD_REPO, sha256=digest)
        self.make_userscript(self.base / "zusage-mobile.user.js", OLD_REPO)
        done = run_checker(self.root, OLD_REPO,
                           "--zip", str(self.base / "good.zip"),
                           "--manifest", str(self.base / "good.manifest.json"),
                           "--userscript", str(self.base / "zusage-mobile.user.js"))
        self.assertEqual(done.returncode, 0, done.stdout)

    def test_stale_zip_homepage_is_rejected(self):
        self.make_zip(self.base / "stale.zip", NEW_REPO)
        self.make_manifest(self.base / "ok.manifest.json", OLD_REPO)
        done = run_checker(self.root, OLD_REPO, "--zip", str(self.base / "stale.zip"),
                           "--manifest", str(self.base / "ok.manifest.json"))
        self.assertEqual(done.returncode, 1)
        self.assertIn("homepage", done.stdout)

    def test_manifest_repository_mismatch_is_rejected(self):
        self.make_manifest(self.base / "stale.manifest.json", NEW_REPO)
        done = run_checker(self.root, OLD_REPO,
                           "--manifest", str(self.base / "stale.manifest.json"))
        self.assertEqual(done.returncode, 1)
        self.assertIn("清单身份不符", done.stdout)

    def test_manifest_wrong_asset_name_is_rejected(self):
        self.make_manifest(self.base / "badasset.manifest.json", OLD_REPO)
        doc = json.loads((self.base / "badasset.manifest.json").read_text())
        doc["asset"]["name"] = "raxbox-v1.2.3.zip"
        write(self.base, "badasset.manifest.json", json.dumps(doc))
        done = run_checker(self.root, OLD_REPO,
                           "--manifest", str(self.base / "badasset.manifest.json"))
        self.assertEqual(done.returncode, 1)
        self.assertIn("资产命名漂移", done.stdout)

    def test_gitcode_catalog_fixed_owner_is_enforced(self):
        exp = checker.build_expectations(OLD_REPO)
        cat = {"name": checker.MARKET, "plugins": [{
            "name": PLUGIN, "version": "1.2.3", "icon": exp["icon"],
            "source": {"source": "url", "type": "zip",
                       "url": f"https://gitcode.com/other-owner/{PLUGIN}/releases/download/v1.2.3/x.zip",
                       "sha256": "x"}}]}
        write(self.base, "cat-gitcode.json", json.dumps(cat))
        done = run_checker(self.root, OLD_REPO, "--catalog", str(self.base / "cat-gitcode.json"))
        self.assertEqual(done.returncode, 1)
        self.assertIn(checker.GITCODE_REPO, done.stdout)

    def test_userscript_wrong_update_url_is_rejected(self):
        self.make_userscript(self.base / "zusage-mobile.user.js", NEW_REPO)
        done = run_checker(self.root, OLD_REPO,
                           "--userscript", str(self.base / "zusage-mobile.user.js"))
        self.assertEqual(done.returncode, 1)
        self.assertIn("油猴更新地址不符", done.stdout)


class RealTreeSmokeTest(unittest.TestCase):
    def test_real_tree_passes_with_current_repo_identity(self):
        """以常量模块当前值为目标身份，真实树必须全绿；B 步翻转后本用例无需改即保持绿。"""
        done = subprocess.run(
            [sys.executable, "-B", str(ROOT / "scripts" / "check_brand_identity.py"),
             "--repo", repo_identity.GITHUB_REPOSITORY],
            capture_output=True, text=True, cwd=str(ROOT))
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)


if __name__ == "__main__":
    unittest.main()
