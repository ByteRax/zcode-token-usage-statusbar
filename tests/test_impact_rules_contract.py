# -*- coding: utf-8 -*-
"""scripts/check_impact.py 与 scripts/check_impact_rules.json 的行为与契约测试。

覆盖：
- 规则自检契约（sync_plugin.FILES 100% 覆盖、非空模式命中、docs_only 白名单与消费者不交集）
- 临时 Git 仓库对抗测试（干净 HEAD、committed、staged、unstaged、untracked、rename/copy/delete、
  空格/中文/方括号、非法/缺失 base ref、unmerged 冲突、高风险路径、未知路径、纯文档与 README 消费者、
  运行中改文件指纹探测）
"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

check_impact = load_module("check_impact_under_test", ROOT / "scripts" / "check_impact.py")
sync_plugin = load_module("sync_plugin_for_impact", ROOT / "sync_plugin.py")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def _git(repo, *args):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", LC_ALL="C")
    proc = subprocess.run(
        ["git", "-C", str(repo)] + list(args),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        env=env,
        creationflags=NO_WINDOW,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {proc.stderr.decode('utf-8', 'replace')}")
    return proc.stdout.decode("utf-8", "replace").strip()


def _init_mini_repo(base_dir):
    """创建带最小源码/测试结构与 refs/remotes/fork/main 的隔离临时 Git 仓库。"""
    repo = Path(base_dir) / "repo"
    repo.mkdir()
    _git(repo, "init", "--quiet")
    _git(repo, "config", "user.name", "Impact Test")
    _git(repo, "config", "user.email", "impact@example.invalid")
    _git(repo, "config", "core.autocrlf", "false")
    _git(repo, "config", "core.quotepath", "false")

    # 写入规则依赖的最小骨架文件，保证规则展开非空
    files = {
        "README.md": "# readme\n",
        "specs/sample.md": "# spec\n",
        "docs/guide.md": "# guide\n",
        "docs/ui/ui-lab.html": "<html></html>\n",
        "docs/rotator-packs/extra-packs.json": "{}\n",
        "src/pet/00-pet.cjs": "// pet\n",
        "pet-library.cjs": "// pet\n",
        "plugins/zcode-token-usage-statusbar/pet-library.cjs": "// pet\n",
        "inject-main.cjs": "// main\n",
        "scripts/deploy_hot.py": "# deploy\n",
        "tests/pet-parse.test.cjs": "// t\n",
        "tests/overlay-pet-client.test.cjs": "// t\n",
        "tests/overlay-mascot-pet-wiring.test.cjs": "// t\n",
        "tests/overlay-pixel-mascot.test.cjs": "// t\n",
        "tests/inject-pet-library.test.cjs": "// t\n",
        "tests/plugin-updater.test.cjs": "// t\n",
        "tests/plugin-hot-swap.test.cjs": "// t\n",
        "tests/overlay-settings.test.cjs": "// t\n",
        "tests/overlay-status-rotator.test.cjs": "// t\n",
        "tests/ui-lab.test.cjs": "// t\n",
        "tests/ui-visual-diff.test.cjs": "// t\n",
        "tests/js-scan.test.cjs": "// t\n",
        "tests/test_pet_atlas_qa.py": "# t\n",
        "tests/test_plugin_package.py": "# t\n",
        "tests/test_plugin_runtime.py": "# t\n",
        "tests/test_check_all.py": "# t\n",
        "tests/test_fixture_portability.py": "# t\n",
        "tests/test_test_file_layout.py": "# t\n",
        "tests/test_install_prompt_contract.py": "# t\n",
        "tests/test_ui_lab_build.py": "# t\n",
        "tests/test_statusbar_rate.py": "# t\n",
        "tests/test_deploy_hot.py": "# t\n",
        # 填充若干其他测试文件，避免小仓库触发比例阈值回退
        **{f"tests/overlay-pad-{i:02d}.test.cjs": "// pad\n" for i in range(30)},
        **{f"tests/test_pad_{i:02d}.py": "# pad\n" for i in range(15)},
    }
    for rel, content in files.items():
        p = repo / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")

    _git(repo, "add", ".")
    _git(repo, "commit", "--quiet", "-m", "base")
    head = _git(repo, "rev-parse", "HEAD")
    _git(repo, "update-ref", "refs/remotes/fork/main", head)
    return repo, head


class ImpactRulesContractTests(unittest.TestCase):
    """不依赖具体 Git 历史的规则声明静态契约测试。"""

    def test_all_sync_plugin_files_and_copies_are_explicitly_covered(self):
        rules = check_impact.load_rules()
        uncovered = []
        for name in sync_plugin.FILES:
            for rel in (name, sync_plugin.PLUGIN_PREFIX + name):
                in_full = any(check_impact.match_glob(rel, g) for g in rules["full_fallback_globs"])
                in_rule = any(
                    check_impact.match_glob(rel, g)
                    for r in rules["rules"]
                    for g in r["source_globs"]
                )
                if not (in_full or in_rule):
                    uncovered.append(rel)
        self.assertEqual(uncovered, [], f"以下分发文件未被影响规则或回退表覆盖：{uncovered}")

    def test_all_rule_patterns_match_real_tests_in_repo(self):
        rules = check_impact.load_rules()
        dn, dp = check_impact.discover_test_files(ROOT)
        self.assertGreater(len(dn), 150)
        self.assertGreater(len(dp), 60)
        empty_hits = []
        for rule in rules["rules"]:
            _, ne = check_impact._expand_patterns(
                rule.get("node_patterns", ()), dn, rule.get("allow_empty_patterns")
            )
            _, pe = check_impact._expand_patterns(
                rule.get("python_patterns", ()), dp, rule.get("allow_empty_patterns")
            )
            if ne or pe:
                empty_hits.append((rule["id"], ne, pe))
        self.assertEqual(empty_hits, [], f"规则内存在未命中真实测试的模式：{empty_hits}")

    def test_protected_docs_are_excluded_from_docs_only(self):
        rules = check_impact.load_rules()
        must_not_be_docs_only = (
            "README.md",
            "README.zh-CN.md",
            "README.en.md",
            "docs/ui/ui-lab.html",
            "docs/ui/DESIGN.md",
            "docs/rotator-packs/extra-packs.json",
            "docs/promo/icon.webp",
            ".zcode/rules/repo-workflow.md",
            ".zcode/skills/zcode-github-release/SKILL.md",
            "marketplace.json",
            "skill/zcode-statusbar-install/SKILL.md",
        )
        for path in must_not_be_docs_only:
            self.assertFalse(
                check_impact._is_docs_only_path(path, rules),
                f"{path} 存在测试消费者，绝不能进入 docs_only 白名单",
            )
        must_be_docs_only = (
            "specs/dev-loop-speed.md",
            "docs/user-guide.md",
            "AGENTS.md",
            "tests/README.md",
            ".zcode/rules/tests.md",
            ".zcode/agents/review-runner.md",
        )
        for path in must_be_docs_only:
            self.assertTrue(check_impact._is_docs_only_path(path, rules), f"{path} 应属于纯文档白名单")

    def test_match_glob_handles_double_star_and_brackets(self):
        self.assertTrue(check_impact.match_glob("specs/a/b/c.md", "specs/**/*.md"))
        self.assertTrue(check_impact.match_glob("specs/top.md", "specs/**/*.md"))
        self.assertFalse(check_impact.match_glob("docs/ui/a.md", "docs/*.md"))
        self.assertTrue(check_impact.match_glob("docs/guide.md", "docs/*.md"))
        self.assertTrue(check_impact.match_glob("src/pet/00-a.cjs", "src/pet/**"))
        self.assertFalse(check_impact.match_glob("src/pet2/00-a.cjs", "src/pet/**"))


class ImpactPlanGitFixtureTests(unittest.TestCase):
    """临时 Git 仓库上的全场景选测与保守回退行为测试。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.repo, self.base_sha = _init_mini_repo(self._tmp.name)

    def test_clean_tree_reports_no_changes(self):
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "NO_CHANGES")
        self.assertEqual(plan["selected_node_files"], [])
        self.assertEqual(plan["selected_python_files"], [])
        self.assertEqual(plan["changed_files"], [])

    def test_committed_pet_change_selects_pet_family(self):
        (self.repo / "src/pet/00-pet.cjs").write_text("// changed\n", encoding="utf-8")
        _git(self.repo, "add", "src/pet/00-pet.cjs")
        _git(self.repo, "commit", "--quiet", "-m", "edit pet")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("fam_pet", plan["matched_rules"])
        self.assertIn("tests/pet-parse.test.cjs", plan["selected_node_files"])
        self.assertIn("tests/test_pet_atlas_qa.py", plan["selected_python_files"])
        self.assertIn("build_pet", plan["required_quick_ids"])
        self.assertIn("sync_plugin", plan["required_quick_ids"])
        self.assertGreater(plan["selection_skipped_node"], 0)

    def test_staged_unstaged_and_untracked_union(self):
        (self.repo / "scripts/deploy_hot.py").write_text("# staged\n", encoding="utf-8")
        _git(self.repo, "add", "scripts/deploy_hot.py")
        (self.repo / "README.md").write_text("# unstaged\n", encoding="utf-8")
        (self.repo / "specs/new-note.md").write_text("# untracked spec\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("tests/test_deploy_hot.py", plan["selected_python_files"])
        self.assertIn("tests/test_install_prompt_contract.py", plan["selected_python_files"])
        self.assertIn("tests/overlay-settings.test.cjs", plan["selected_node_files"])

    def test_docs_only_change_returns_docs_only_not_full(self):
        (self.repo / "specs/sample.md").write_text("# updated\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "DOCS_ONLY")
        self.assertEqual(plan["selected_node_files"], [])
        self.assertEqual(plan["selected_python_files"], [])

    def test_readme_or_rotator_pack_is_never_docs_only(self):
        (self.repo / "docs/rotator-packs/extra-packs.json").write_text('{"v":2}\n', encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("tests/overlay-status-rotator.test.cjs", plan["selected_node_files"])

    def test_high_risk_path_triggers_full_fallback(self):
        (self.repo / "inject-main.cjs").write_text("// mod\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "FULL_FALLBACK")
        self.assertIn("high_risk_path:inject-main.cjs", plan["fallback_reason"])
        self.assertEqual(len(plan["selected_node_files"]), len(plan["discovered_node_files"]))
        self.assertEqual(len(plan["selected_python_files"]), len(plan["discovered_python_files"]))

    def test_unknown_untracked_file_triggers_full_fallback(self):
        (self.repo / "rogue_module.cjs").write_text("// rogue\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "FULL_FALLBACK")
        self.assertIn("unmapped_path:rogue_module.cjs", plan["fallback_reason"])

    def test_special_filename_with_spaces_brackets_unicode_is_handled_safely(self):
        # 未知带空格/方括号/中文路径必须完整解析并保守回退，绝不能被截断或崩溃
        weird = "misc [1] 中文 文件.txt"
        (self.repo / weird).write_text("hi\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "FULL_FALLBACK")
        self.assertIn(weird, [f["path"] for f in plan["changed_files"]])
        self.assertIn(weird, plan["fallback_reason"])

    def test_single_test_file_triggers_itself_and_sentinel(self):
        (self.repo / "tests/js-scan.test.cjs").write_text("// edited\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertEqual(plan["selected_node_files"], ["tests/js-scan.test.cjs"])
        self.assertEqual(plan["selected_python_files"], ["tests/test_fixture_portability.py"])

    def test_single_test_statusbar_rate_links_ui_lab_hidden_dependency(self):
        (self.repo / "tests/test_statusbar_rate.py").write_text("# edited\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("ui_lab_build", plan["required_quick_ids"])
        self.assertIn("tests/ui-lab.test.cjs", plan["selected_node_files"])
        self.assertIn("tests/test_ui_lab_build.py", plan["selected_python_files"])
        self.assertIn("tests/test_test_file_layout.py", plan["selected_python_files"])

    def test_rename_old_and_new_both_considered_and_deleted_test_falls_back(self):
        _git(self.repo, "mv", "tests/js-scan.test.cjs", "tests/js-scan-renamed.test.cjs")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "FULL_FALLBACK")
        self.assertIn("deleted_or_renamed_test:tests/js-scan.test.cjs", plan["fallback_reason"])

    def test_missing_or_invalid_base_ref_falls_back_safely(self):
        plan_bad = check_impact.plan_impact(self.repo, base_ref="--exec=evil")
        self.assertEqual(plan_bad["decision"], "FULL_FALLBACK")
        self.assertIn("invalid_base_ref", plan_bad["fallback_reason"])

        plan_missing = check_impact.plan_impact(self.repo, base_ref="refs/heads/no-such-branch")
        self.assertEqual(plan_missing["decision"], "FULL_FALLBACK")
        self.assertIn("base_ref_missing", plan_missing["fallback_reason"])

    def test_unmerged_conflict_falls_back(self):
        # 构造真实合并冲突
        _git(self.repo, "checkout", "--quiet", "-b", "branch-a")
        (self.repo / "specs/sample.md").write_text("from a\n", encoding="utf-8")
        _git(self.repo, "commit", "--quiet", "-am", "a")
        _git(self.repo, "checkout", "--quiet", self.base_sha)
        _git(self.repo, "checkout", "--quiet", "-b", "branch-b")
        (self.repo / "specs/sample.md").write_text("from b\n", encoding="utf-8")
        _git(self.repo, "commit", "--quiet", "-am", "b")
        proc = subprocess.run(
            ["git", "-C", str(self.repo), "merge", "branch-a"],
            capture_output=True,
            creationflags=NO_WINDOW,
        )
        self.assertNotEqual(proc.returncode, 0)
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "FULL_FALLBACK")
        self.assertEqual(plan["fallback_reason"], "git_unmerged_conflict")

    def test_snapshot_fingerprint_detects_mid_run_modification(self):
        fp1 = check_impact.snapshot_fingerprint(self.repo)
        self.assertTrue(fp1["ok"])
        self.assertFalse(fp1["dirty"])
        (self.repo / "specs/sample.md").write_text("# modified mid-run\n", encoding="utf-8")
        fp2 = check_impact.snapshot_fingerprint(self.repo)
        self.assertTrue(fp2["ok"])
        self.assertTrue(fp2["dirty"])
        self.assertNotEqual(fp1["digest"], fp2["digest"])


if __name__ == "__main__":
    unittest.main()
