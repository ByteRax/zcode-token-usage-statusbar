# -*- coding: utf-8 -*-
"""scripts/check_impact.py 与 scripts/check_impact_rules.json 的行为与契约测试。

覆盖：
- 规则自检契约（sync_plugin.FILES 100% 覆盖、非空模式命中、docs_only 白名单与消费者不交集）
- 临时 Git 仓库对抗测试（干净 HEAD、committed、staged、unstaged、untracked、rename/copy/delete、
  空格/中文/方括号、非法/缺失 base ref、unmerged 冲突、高风险路径、未知路径、纯文档与 README 消费者、
  运行中改文件指纹探测）
- 回退矩阵其余分支（三个占比阈值、规则模式落空、换行路径、子模块、默认基线缺失、删除与新增测试、
  计划的确定性与可序列化、指纹覆盖未跟踪内容但不含忽略文件）
"""
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

check_impact = load_module("check_impact_under_test", ROOT / "scripts" / "check_impact.py")
sync_plugin = load_module("sync_plugin_for_impact", ROOT / "sync_plugin.py")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def _git(repo, *args):
    """在迷你仓库里跑 git。maintenance.auto=false：提交之后不让 git 拉起后台自动维护——它在十几毫秒后往仓库里写
    info/refs 之类的文件，用例结束删临时目录时正好撞上（Apple Git 2.54 实测），报 Directory not empty。
    gc.auto=0 拦不住它（同一夹具实测：6 轮里 6 轮照样写；maintenance.auto=false 是 0 轮）。迷你仓库用完即删，不需要维护。"""
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", LC_ALL="C")
    proc = subprocess.run(
        ["git", "-c", "maintenance.auto=false", "-C", str(repo)] + list(args),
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
        "docs/sample.md": "# doc\n",
        "docs/guide.md": "# guide\n",
        "docs/ui/ui-lab.html": "<html></html>\n",
        "docs/rotator-packs/extra-packs.json": "{}\n",
        "src/pet/00-pet.cjs": "// pet\n",
        "pet-library.cjs": "// pet\n",
        "plugins/zcode-token-usage-statusbar/pet-library.cjs": "// pet\n",
        "inject-main.cjs": "// main\n",
        "scripts/deploy_hot.py": "# deploy\n",
        # fam_single_script_jin10_smoke（金十准入冒烟脚本）的消费者桩：脚本曾不在任何规则里，
        # --dev 一碰就按未映射路径回退全量，它的退出码回归也不会被自动选中
        "scripts/jin10_smoke.mjs": "// smoke\n",
        "tests/jin10-smoke-exit.test.cjs": "// t\n",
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
        "tests/test_hot3.py": "# t\n",   # 组合协议（scripts/hot3.py）的消费者：fam_single_script_deploy_hot
        # Hot Update 3.0 R2 的回归（幂等请求、回滚一致性、恢复与身份、回收、对抗审查场景）：同一族的消费者
        "tests/test_hot3_r2_requests.py": "# t\n",
        "tests/test_hot3_r2_rollback.py": "# t\n",
        "tests/test_hot3_r2_recovery.py": "# t\n",
        "tests/test_hot3_r2_gc.py": "# t\n",
        "tests/test_hot3_r2_adversarial.py": "# t\n",
        "tests/test_hot3_r2_perf.py": "# t\n",
        "tests/test_hot3_r2_edges.py": "# t\n",
        "tests/test_hot3_r2_crash_matrix.py": "# t\n",
        "tests/test_hot3_r2_soak.py": "# t\n",
        "tests/test_hot3_r2_stateful.py": "# t\n",
        "tests/test_hot3_r2_multiprocess.py": "# t\n",
        # fam_skill（docs/SKILL-INSTALL.md）与 fam_docs_ui（docs/ui/ui-lab.html）的消费者桩：
        # 这两个文档在 denylist，规则展开在这些迷你仓库用例里必须非空
        "tests/test_skill_asset.py": "# t\n",
        "tests/test_skill_bootstrap.py": "# t\n",
        # fam_agent_docs（AGENTS.md、docs/rules|.zcode/skills|agents 与两个静态契约检查器）的消费者桩
        "tests/test_agent_docs.py": "# t\n",
        "tests/test_check_conventions.py": "# t\n",
        # test_statusbar_rate.py 的 SCHEMA 下游消费者桩
        "tests/test_all_projects_usage.py": "# t\n",
        "tests/test_remote_targets.py": "# t\n",
        "tests/test_serve_stdio.py": "# t\n",
        "tests/test_speed_history.py": "# t\n",
        "tests/test_worktree_snapshot.py": "# t\n",
        "tests/overlay-ui-tokens.test.cjs": "// t\n",
        "tests/overlay-ui-token-wraps.test.cjs": "// t\n",
        "tests/overlay-formatters-golden.test.cjs": "// t\n",
        "tests/overlay-quota-detail-settings.test.cjs": "// t\n",
        "tests/overlay-pet-library-ui.test.cjs": "// t\n",
        "tests/overlay-usage-detail-dialog.test.cjs": "// t\n",
        "tests/wb-ui-tokens.test.cjs": "// t\n",
        "tests/extension-ui-tokens.test.cjs": "// t\n",
        "tests/test_ui_consistency.py": "# t\n",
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
            "docs/rules/repo-workflow.md",
            ".zcode/skills/zcode-github-release/SKILL.md",
            "marketplace.json",
            "skill/zcode-statusbar-install/SKILL.md",
            "docs/SKILL-INSTALL.md",
            # 代理面向文本有两个静态契约检查器与各自的回归：改它不是「纯文档」
            "AGENTS.md",
            "docs/rules/tests.md",
            ".zcode/skills/zcode-health-review/SKILL.md",
            ".zcode/agents/review-runner.md",


        )
        for path in must_not_be_docs_only:
            self.assertFalse(
                check_impact._is_docs_only_path(path, rules),
                f"{path} 存在测试消费者，绝不能进入 docs_only 白名单",
            )
        must_be_docs_only = (
            "docs/sample.md",
            "docs/user-guide.md",
            "tests/README.md",


        )
        for path in must_be_docs_only:
            self.assertTrue(check_impact._is_docs_only_path(path, rules), f"{path} 应属于纯文档白名单")

    def test_match_glob_handles_double_star_and_brackets(self):
        self.assertTrue(check_impact.match_glob("docs/a/b/c.md", "docs/**/*.md"))
        self.assertTrue(check_impact.match_glob("docs/top.md", "docs/**/*.md"))
        self.assertFalse(check_impact.match_glob("docs/ui/a.md", "docs/*.md"))
        self.assertTrue(check_impact.match_glob("docs/guide.md", "docs/*.md"))
        self.assertTrue(check_impact.match_glob("src/pet/00-a.cjs", "src/pet/**"))
        self.assertFalse(check_impact.match_glob("src/pet2/00-a.cjs", "src/pet/**"))

    def test_helper_rules_carry_the_portability_sentinel(self):
        # test_fixture_portability.py 扫描 tests/*.test.cjs 与 tests/helpers/*.cjs：凡规则覆盖 tests/helpers/**，
        # 就必须带上这个棘轮，否则改坏夹具会被 --changed 漏跑（可移植性棘轮红、选测却绿的假通过）
        rules = check_impact.load_rules()
        offenders = [rule["id"] for rule in rules["rules"]
                     if any(g.startswith("tests/helpers/") for g in rule.get("source_globs", ()))
                     and "tests/test_fixture_portability.py" not in rule.get("python_patterns", [])]
        self.assertEqual(offenders, [], "覆盖 helpers 夹具的规则必须带可移植性棘轮")

    def test_cross_test_imports_are_registered_as_specials(self):
        # tests/test_*.py 之间的顶层导入：改被导入方必须带上导入方，否则 --changed 漏跑导入方（当前仓库
        # 唯一一对是 test_bridge_pending -> test_renderer_bridge；出现第二对时这里会点名）
        pattern = re.compile(r"^\s*(?:from|import)\s+(test_[A-Za-z0-9_]+)", re.M)
        registered = {name: set(special.get("python_patterns", ()))
                      for name, special in check_impact.load_rules()["single_test_specials"].items()}
        missed = []
        for path in sorted((ROOT / "tests").glob("test_*.py")):
            importer = "tests/" + path.name
            modules = set(pattern.findall(path.read_text(encoding="utf-8")))
            modules.discard(path.stem)   # 自己 import 自己（典型：类型引用）不算联动
            for module in sorted(modules):
                imported = f"tests/{module}.py"
                # 登记键是被导入方：改 tests/test_M.py 必须带上导入方 tests/<本文件>
                if (ROOT / imported).is_file() and importer not in registered.get(imported, set()):
                    missed.append((imported, importer))
        self.assertEqual(missed, [], "以下「被导入方 → 导入方」联动未登记进 single_test_specials")

    def test_guard_tests_are_selected_by_the_source_families_they_guard(self):
        # 每日巡检 2026-12-21：#993 的宿主读风暴回压守护、#992 的减少动态效果全局守卫、#990 的订阅固定集合数组
        # 契约落地时都没进影响面族——之后纯源码改动的 --changed / --dev 选测不会重跑它们（全量 gate 仍覆盖）。
        # 这里按真实仓库的发现清单核对：守护测试存在，且被它所守护的源码族的 node_patterns 命中。
        rules = check_impact.load_rules()
        by_id = {rule["id"]: rule for rule in rules["rules"]}
        node, _ = check_impact.discover_test_files(ROOT)
        expected = {
            # 读 src/theme-pack/snowtale/06-host-watch.js；减少动态效果守卫扫描整个 src/，随动画源最集中的主题族走
            # （不登进 fam_overlay：那会改动浮层细化用例写死的文件数账，见 ImpactPlanOverlayRefineTests）
            "fam_theme": ("tests/host-watch-read-storm.test.cjs", "tests/host-watch-hidden-timer.test.cjs",
                          "tests/ignore-reduced-motion.test.cjs"),
            # 会加载内核的订阅契约：改额度客户端时要带上（同在 fam_kernel_loaders）
            "fam_quota": ("tests/inject-quota-pinned-array.test.cjs",),
            "fam_kernel_loaders": ("tests/inject-quota-pinned-array.test.cjs", "tests/quota-team-plan.test.cjs"),
        }
        missed = []
        for rule_id, guards in expected.items():
            patterns = by_id[rule_id]["node_patterns"]
            for rel in guards:
                if rel not in node:
                    missed.append((rule_id, rel, "测试文件不存在"))
                elif not any(check_impact.match_glob(rel, glob) for glob in patterns):
                    missed.append((rule_id, rel, "不在该族 node_patterns"))
        self.assertEqual(missed, [], f"以下守护测试没有被它所守护的源码族选中：{missed}")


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

    def _stub_family_tests(self, rule_id):
        """按真实仓库里该族模式命中的测试清单，在迷你仓库建同名空桩（规则展开非空、占比不触发回退）。"""
        rule = next(r for r in check_impact.load_rules()["rules"] if r["id"] == rule_id)
        real_node, real_python = check_impact.discover_test_files(ROOT)
        for rel in real_node + real_python:
            patterns = rule["node_patterns"] if rel.endswith(".cjs") else rule["python_patterns"]
            if any(check_impact.match_glob(rel, glob) for glob in patterns):
                p = self.repo / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text("// t\n" if rel.endswith(".cjs") else "# t\n", encoding="utf-8")

    def _commit_change(self, rel, content):
        p = self.repo / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")
        _git(self.repo, "add", ".")
        _git(self.repo, "commit", "--quiet", "-m", "edit")

    def test_theme_pack_change_selects_the_host_watch_and_reduced_motion_guards(self):
        # 每日巡检 2026-12-21：#993 的读风暴回压守护与 #992 的减少动态效果全局守卫落地时没进任何族，
        # 之后改 src/theme-pack/** 的选测把它们漏掉；端到端锁住「改主题包源码 → 两条守护进计划」
        self._stub_family_tests("fam_theme")
        self._commit_change("src/theme-pack/snowtale/06-host-watch.js", "// changed\n")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED", plan["fallback_reason"])
        self.assertIn("fam_theme", plan["matched_rules"])
        for guard in ("tests/host-watch-read-storm.test.cjs", "tests/host-watch-hidden-timer.test.cjs",
                      "tests/ignore-reduced-motion.test.cjs"):
            self.assertIn(guard, plan["selected_node_files"])

    def test_quota_client_change_selects_the_pinned_array_subscription_contract(self):
        # 每日巡检 2026-12-21：#990 的订阅固定集合数组契约 tests/inject-quota-pinned-array.test.cjs 只在
        # fam_overlay（tests/inject-*.test.cjs）与内核语料里被带到；改 quota-client.cjs 的选测也必须带上它
        self._stub_family_tests("fam_quota")
        self._commit_change("quota-client.cjs", "// changed\n")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED", plan["fallback_reason"])
        self.assertIn("fam_quota", plan["matched_rules"])
        self.assertIn("tests/inject-quota-pinned-array.test.cjs", plan["selected_node_files"])
        self.assertIn("tests/quota-team-plan.test.cjs", plan["selected_node_files"])

    def test_staged_unstaged_and_untracked_union(self):
        (self.repo / "scripts/deploy_hot.py").write_text("# staged\n", encoding="utf-8")
        _git(self.repo, "add", "scripts/deploy_hot.py")
        (self.repo / "README.md").write_text("# unstaged\n", encoding="utf-8")
        (self.repo / "docs/new-note.md").write_text("# untracked doc\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("tests/test_deploy_hot.py", plan["selected_python_files"])
        self.assertIn("tests/test_install_prompt_contract.py", plan["selected_python_files"])
        self.assertIn("tests/overlay-settings.test.cjs", plan["selected_node_files"])

    def test_docs_only_change_returns_docs_only_not_full(self):
        (self.repo / "docs/sample.md").write_text("# updated\n", encoding="utf-8")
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
        # R2 审查 MINOR：单测试改动必须带 single_test 依赖组（fast gate cohort 匹配依赖它）
        self.assertIn("single_test", plan["dependency_groups"])

    def test_single_test_statusbar_rate_links_ui_lab_hidden_dependency(self):
        (self.repo / "tests/test_statusbar_rate.py").write_text("# edited\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("ui_lab_build", plan["required_quick_ids"])
        self.assertIn("tests/ui-lab.test.cjs", plan["selected_node_files"])
        self.assertIn("tests/test_ui_lab_build.py", plan["selected_python_files"])
        self.assertIn("tests/test_test_file_layout.py", plan["selected_python_files"])
        # SCHEMA 常量被五个下游测试直接导入：改坏共享 SCHEMA 时不能漏跑它们
        for name in ("tests/test_all_projects_usage.py", "tests/test_remote_targets.py", "tests/test_serve_stdio.py",
                     "tests/test_speed_history.py", "tests/test_worktree_snapshot.py"):
            self.assertIn(name, plan["selected_python_files"])

    def test_skill_install_doc_change_selects_the_skill_family(self):
        # docs/SKILL-INSTALL.md 被测试源码级断言（破坏脚本路径/资产名会让 test_skill_asset.py 红），
        # 绝不能判成 DOCS_ONLY 假通过
        (self.repo / "docs/SKILL-INSTALL.md").write_text("# broken path\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("fam_skill", plan["matched_rules"])
        self.assertIn("tests/test_skill_asset.py", plan["selected_python_files"])

    def test_jin10_smoke_script_change_selects_its_exit_code_regression(self):
        # scripts/jin10_smoke.mjs 此前不在任何规则里：--dev 一碰就按未映射路径回退全量，
        # 而「失败必须非零退出」只有 tests/jin10-smoke-exit.test.cjs 守着（不联网，fetch 替身）
        (self.repo / "scripts" / "jin10_smoke.mjs").write_text("// edited\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("fam_single_script_jin10_smoke", plan["matched_rules"])
        self.assertIn("tests/jin10-smoke-exit.test.cjs", plan["selected_node_files"])

    def test_agent_facing_text_change_selects_the_doc_contract_tests(self):
        # AGENTS.md、分层规则、技能与子代理定义受 check_agent_docs.py（预检）和两份回归守护：
        # 写进死路径、把文本写长、新增易变事实都要被 --changed 抓到，不能判成 DOCS_ONLY 假通过
        for rel in ("AGENTS.md", "docs/rules/quality.md", ".zcode/skills/skill-x/SKILL.md", ".zcode/agents/helper.md"):
            (self.repo / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.repo / rel).write_text("# edited\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("fam_agent_docs", plan["matched_rules"])
        for name in ("tests/test_agent_docs.py", "tests/test_check_conventions.py"):
            self.assertIn(name, plan["selected_python_files"])
        for name in ("agent_docs", "check_conventions"):
            self.assertIn(name, plan["required_quick_ids"])
        # 改基线等于改棘轮本身：与其它检查器配置一样走高风险路径的全量回退
        (self.repo / "scripts").mkdir(exist_ok=True)
        (self.repo / "scripts" / "agent_docs_baseline.json").write_text("{}\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "FULL_FALLBACK")
        self.assertIn("high_risk_path:scripts/agent_docs_baseline.json", plan["fallback_reason"])

    def test_shard_change_selects_the_version_check_and_the_checker_is_high_risk(self):
        # 规则表层面：改分片带上 VERSION 顺延检查，且这个步骤确实登记在预检里。迷你仓库没有铺全 fam_overlay 的模式
        # （模式落空按设计回退全量），所以计划的展开不在这里验，验的是登记本身与两处的一致
        rules = json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))
        fam_overlay = next(rule for rule in rules["rules"] if rule["id"] == "fam_overlay")
        self.assertIn("check_overlay_version", fam_overlay["required_quick"])
        check_all = load_module("check_all_for_version_rule", ROOT / "scripts" / "check_all.py")
        self.assertIn("check_overlay_version", [step[3] for step in check_all.consistency_commands()])
        # 改检查器本身与其它检查器一样走高风险路径的全量回退
        (self.repo / "scripts").mkdir(exist_ok=True)
        (self.repo / "scripts" / "check_overlay_version.py").write_text("# edited\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "FULL_FALLBACK")
        self.assertIn("high_risk_path:scripts/check_overlay_version.py", plan["fallback_reason"])

    def test_overlay_shard_change_selects_every_overlay_test(self):
        # 按源码切片计数断言的用例（overlay-port-patches 等）散落在 tests/overlay-*.test.cjs 里：
        # 改任一分片就整族全选。迷你仓库铺不满这组模式，这里锁登记本身——规则表被收窄即红
        rules = json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))
        fam_overlay = next(rule for rule in rules["rules"] if rule["id"] == "fam_overlay")
        self.assertIn("src/overlay/**", fam_overlay["source_globs"])
        self.assertIn("tests/overlay-*.test.cjs", fam_overlay["node_patterns"])

    def test_new_untracked_python_test_also_carries_the_portability_sentinel(self):
        # 与 Node 侧同款：新增 Python 测试也要带上可移植性哨兵（test_fixture_portability 扫全部测试文件）
        (self.repo / "tests/test_brand_new.py").write_text("# t\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertEqual(plan["selected_python_files"],
                         ["tests/test_brand_new.py", "tests/test_fixture_portability.py", "tests/test_test_file_layout.py"])
        self.assertEqual(plan["selected_node_files"], [])
        self.assertIn("single_test", plan["dependency_groups"], "Python 单测试改动同样入册 single_test 依赖组")

    def test_name_status_parser_keeps_rename_and_copy_pairs(self):
        # R/C 各占两个路径（old, new）；漏掉 C 会让后续 token 流错位，rename 与普通路径全被读歪
        entries, err = check_impact._parse_name_status_z(b"C\0src/old.cjs\0src/new.cjs\0R\0a.cjs\0b.cjs\0M\0keep.cjs\0")
        self.assertIsNone(err)
        self.assertEqual(entries, [("C", "src/new.cjs", "src/old.cjs"), ("R", "b.cjs", "a.cjs"), ("M", "keep.cjs", None)])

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
        (self.repo / "docs/sample.md").write_text("from a\n", encoding="utf-8")
        _git(self.repo, "commit", "--quiet", "-am", "a")
        _git(self.repo, "checkout", "--quiet", self.base_sha)
        _git(self.repo, "checkout", "--quiet", "-b", "branch-b")
        (self.repo / "docs/sample.md").write_text("from b\n", encoding="utf-8")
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
        (self.repo / "docs/sample.md").write_text("# modified mid-run\n", encoding="utf-8")
        fp2 = check_impact.snapshot_fingerprint(self.repo)
        self.assertTrue(fp2["ok"])
        self.assertTrue(fp2["dirty"])
        self.assertNotEqual(fp1["digest"], fp2["digest"])


class ImpactPlanFallbackMatrixTests(unittest.TestCase):
    """回退矩阵的其余分支：三个阈值、规则模式落空、换行路径、子模块、默认基线缺失、删除与新增、确定性与指纹范围。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.repo, self.base_sha = _init_mini_repo(self._tmp.name)

    def _rules_with(self, **thresholds):
        """基于真实规则文件只改阈值，写到临时文件；规则本身照旧。"""
        rules = json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))
        rules["full_fallback_thresholds"].update(thresholds)
        path = Path(self._tmp.name) / "rules.json"
        path.write_text(json.dumps(rules), encoding="utf-8")
        return path

    def _touch_pet(self):
        (self.repo / "src/pet/00-pet.cjs").write_text("// changed\n", encoding="utf-8")

    def test_each_threshold_ratio_falls_back_on_its_own(self):
        self._touch_pet()
        for threshold, reason in (("max_selected_ratio", "threshold_total_ratio"),
                                  ("max_node_ratio", "threshold_node_ratio"),
                                  ("max_py_ratio", "threshold_python_ratio")):
            with self.subTest(threshold=threshold):
                plan = check_impact.plan_impact(self.repo, rules_path=self._rules_with(**{threshold: 0.001}))
                self.assertEqual((plan["decision"], plan["fallback_reason"].split(":")[0]), ("FULL_FALLBACK", reason))
                self.assertEqual((len(plan["selected_node_files"]), len(plan["selected_python_files"])),
                                 (len(plan["discovered_node_files"]), len(plan["discovered_python_files"])),
                                 "回退后选中的就是全部已发现的测试")
        # 占比恰好等于阈值不回退：判定是严格大于
        exact = check_impact.plan_impact(self.repo)
        self.assertEqual(exact["decision"], "CHANGED")
        node, python = len(exact["selected_node_files"]), len(exact["selected_python_files"])
        disc_node, disc_python = len(exact["discovered_node_files"]), len(exact["discovered_python_files"])
        edge = check_impact.plan_impact(self.repo, rules_path=self._rules_with(
            max_selected_ratio=(node + python) / (disc_node + disc_python),
            max_node_ratio=node / disc_node, max_py_ratio=python / disc_python))
        self.assertEqual(edge["decision"], "CHANGED")
        # 真实规则文件自带的阈值就是规格里的三个数
        thresholds = check_impact.load_rules()["full_fallback_thresholds"]
        self.assertEqual({key: thresholds[key] for key in ("max_selected_ratio", "max_node_ratio", "max_py_ratio")},
                         {"max_selected_ratio": 0.72, "max_node_ratio": 0.85, "max_py_ratio": 0.80})

    def test_a_rule_whose_patterns_match_no_test_falls_back(self):
        # 规则过期（声明的测试文件已不存在）不能静默少跑：命中该规则就回退全量
        (self.repo / "src/quota/00-quota.cjs").parent.mkdir(parents=True, exist_ok=True)
        (self.repo / "src/quota/00-quota.cjs").write_text("// changed\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "FULL_FALLBACK")
        self.assertTrue(plan["fallback_reason"].startswith("empty_rule_pattern:fam_quota:"), plan["fallback_reason"])

    @unittest.skipIf(os.name == "nt", "Windows 文件名不能含换行")
    def test_a_path_with_a_newline_falls_back(self):
        weird = "line\nbreak.txt"
        (self.repo / weird).write_text("x\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "FULL_FALLBACK")
        self.assertTrue(plan["fallback_reason"].startswith("newline_in_path:"), plan["fallback_reason"])

    def test_submodule_change_falls_back(self):
        # 子模块改动（gitlink 160000）没有文件内容可比：回退。用假的 git 输出造出来，不依赖真实子模块
        real_git_run = check_impact._git_run

        def fake_git_run(root, args, timeout=30):
            if "--raw" in args:
                return 0, b":160000 160000 1111111 2222222 M\0vendor/lib\0", b""
            return real_git_run(root, args, timeout)

        self._touch_pet()
        with mock.patch.object(check_impact, "_git_run", side_effect=fake_git_run):
            plan = check_impact.plan_impact(self.repo)
        self.assertEqual((plan["decision"], plan["fallback_reason"]), ("FULL_FALLBACK", "git_submodule_change"))

    def test_missing_default_base_ref_falls_back(self):
        _git(self.repo, "update-ref", "-d", "refs/remotes/fork/main")
        self._touch_pet()
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual((plan["decision"], plan["base_ref"]), ("FULL_FALLBACK", "refs/remotes/fork/main"))
        self.assertIn("base_ref_missing", plan["fallback_reason"])

    def test_explicit_base_ref_is_honoured(self):
        self._touch_pet()
        _git(self.repo, "add", "src/pet/00-pet.cjs")
        _git(self.repo, "commit", "--quiet", "-m", "pet")
        self.assertEqual(check_impact.plan_impact(self.repo)["decision"], "CHANGED")
        same = check_impact.plan_impact(self.repo, base_ref="HEAD")
        self.assertEqual((same["decision"], same["base_ref"], same["base_sha"]), ("NO_CHANGES", "HEAD", same["head_sha"]))

    def test_deleted_source_selects_its_family_but_deleted_test_falls_back(self):
        _git(self.repo, "rm", "--quiet", "src/pet/00-pet.cjs")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual((plan["decision"], plan["changed_files"][0]["statuses"]), ("CHANGED", ["D"]))
        self.assertIn("tests/pet-parse.test.cjs", plan["selected_node_files"])
        _git(self.repo, "rm", "--quiet", "tests/overlay-pad-03.test.cjs")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual((plan["decision"], plan["changed_files"][-1]["statuses"]), ("FULL_FALLBACK", ["D"]))
        self.assertIn("deleted_or_renamed_test:tests/overlay-pad-03.test.cjs", plan["fallback_reason"])

    def test_new_untracked_test_file_selects_itself_and_both_sentinels(self):
        (self.repo / "tests/brand-new.test.cjs").write_text("// t\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertEqual(plan["selected_node_files"], ["tests/brand-new.test.cjs"])
        self.assertEqual(plan["selected_python_files"], ["tests/test_fixture_portability.py", "tests/test_test_file_layout.py"])

    def test_plan_is_deterministic_and_json_serializable(self):
        self._touch_pet()
        first = check_impact.plan_impact(self.repo)
        self.assertEqual(first, check_impact.plan_impact(self.repo))
        self.assertEqual(json.loads(json.dumps(first)), first)
        summary = check_impact.format_plan_summary(first)
        self.assertIn("[计划] CHANGED", summary)
        self.assertIn("[规则] fam_pet", summary)
        self.assertIn("[范围] src/pet/00-pet.cjs -> fam_pet", summary)
        fallback = check_impact.format_plan_summary(check_impact.plan_impact(self.repo, base_ref="refs/heads/nope"))
        self.assertIn("[计划] FULL_FALLBACK", fallback)
        self.assertIn("[回退] ", fallback)

    def test_fingerprint_tracks_untracked_content_but_not_ignored_files(self):
        (self.repo / ".gitignore").write_text("ignored-dir/\n", encoding="utf-8")
        _git(self.repo, "add", ".gitignore")
        _git(self.repo, "commit", "--quiet", "-m", "ignore")
        clean = check_impact.snapshot_fingerprint(self.repo)
        self.assertEqual((clean["ok"], clean["dirty"], clean["untracked_count"]), (True, False, 0))
        (self.repo / "ignored-dir").mkdir()
        (self.repo / "ignored-dir" / "x.bin").write_bytes(b"\x00" * 16)
        self.assertEqual(check_impact.snapshot_fingerprint(self.repo)["digest"], clean["digest"], "忽略文件不进指纹")
        (self.repo / "untracked.txt").write_text("a\n", encoding="utf-8")
        added = check_impact.snapshot_fingerprint(self.repo)
        self.assertEqual((added["dirty"], added["untracked_count"]), (True, 1))
        (self.repo / "untracked.txt").write_text("b\n", encoding="utf-8")
        self.assertNotEqual(check_impact.snapshot_fingerprint(self.repo)["digest"], added["digest"], "未跟踪文件的内容也计入")
        # 调用方显式指定的额外路径同样计入
        self.assertNotEqual(check_impact.snapshot_fingerprint(self.repo, ["src/pet/00-pet.cjs"])["digest"],
                            check_impact.snapshot_fingerprint(self.repo)["digest"])

    def test_fingerprint_outside_a_repository_is_unavailable_not_invented(self):
        empty = Path(self._tmp.name) / "not-a-repo"
        empty.mkdir()
        broken = check_impact.snapshot_fingerprint(empty)
        self.assertEqual((broken["ok"], broken["digest"], broken["error"]), (False, None, "git_head_unavailable"))


OVERLAY_PART_A = "// alpha\nALPHA_ANCHOR_START\nalpha body\nALPHA_ANCHOR_END\n"
OVERLAY_PART_B = "// beta\nBETA_ANCHOR_START\nbeta body\nBETA_ANCHOR_END\n"
OVERLAY_PART_C = "// gamma\nGAMMA_ANCHOR_START\ngamma body\nGAMMA_ANCHOR_END\n"

# tests/helpers/overlay-extract.cjs 替身：文本层面满足 check_deps.py 的扫描
# （该路径在 full_fallback_globs 里，用例绝不修改它，只随基线提交）
_OVERLAY_HELPER_STUB = (
    "'use strict';\n"
    "const NAMED_SLICES = { alphaSlice: ['ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END'] };\n"
    "module.exports = { NAMED_SLICES };\n"
)


def _init_overlay_repo(base_dir):
    """带浮层骨架的迷你仓库：src/overlay 三分片 + 产物 + helper 替身 + fam_overlay
    全部 node/python 模式桩 + 稀释桩，保证规则展开非空且默认阈值不触发。

    文件数账（断言依赖）：fam_overlay 命中 Node = 4 个语义测试 + 30 个 overlay-pad
    + 16 个模式桩 = 50；Node 总发现 = 70（另有 20 个 misc-pad）；Python 选中 10/22。
    细化前 Node 占比 50/70≈0.714，只改 00-alpha 排除 1 个后 49/70=0.70。
    """
    repo = Path(base_dir) / "repo"
    repo.mkdir()
    _git(repo, "init", "--quiet")
    _git(repo, "config", "user.name", "Impact Test")
    _git(repo, "config", "user.email", "impact@example.invalid")
    _git(repo, "config", "core.autocrlf", "false")
    _git(repo, "config", "core.quotepath", "false")

    files = {
        "README.md": "# readme\n",
        "overlay.js": OVERLAY_PART_A + OVERLAY_PART_B + OVERLAY_PART_C,
        "src/overlay/00-alpha.js": OVERLAY_PART_A,
        "src/overlay/05-beta.js": OVERLAY_PART_B,
        "src/overlay/12-gamma.js": OVERLAY_PART_C,
        "tests/helpers/overlay-extract.cjs": _OVERLAY_HELPER_STUB,
        # 四个语义测试：ta 依赖 00-alpha（parts）、tb 整份（whole）、tc 无取用（none）、
        # td 依赖 05-beta（parts）
        "tests/overlay-a.test.cjs":
            "const { sliceOverlay } = require('./helpers/overlay-extract.cjs');\n"
            "const s = sliceOverlay('ALPHA_ANCHOR_START', 'ALPHA_ANCHOR_END');\n",
        "tests/overlay-b.test.cjs":
            "const { readOverlaySource } = require('./helpers/overlay-extract.cjs');\n"
            "const s = readOverlaySource();\n",
        "tests/overlay-c.test.cjs":
            "const assert = require('node:assert/strict');\nassert.ok(true);\n",
        "tests/overlay-d.test.cjs":
            "const { sliceOverlay } = require('./helpers/overlay-extract.cjs');\n"
            "const s = sliceOverlay('BETA_ANCHOR_START', 'BETA_ANCHOR_END');\n",
        # fam_overlay 其余 node_patterns 桩
        "tests/inject-stub.test.cjs": "// t\n",
        "tests/mobile-userscript-stub.test.cjs": "// t\n",
        "tests/plugin-hot-swap.test.cjs": "// t\n",
        "tests/plugin-loader.test.cjs": "// t\n",
        "tests/plugin-restart-boot.test.cjs": "// t\n",
        "tests/plugin-updater.test.cjs": "// t\n",
        "tests/plugin-updater-notes.test.cjs": "// t\n",
        "tests/extension-ui-tokens.test.cjs": "// t\n",
        "tests/wb-ui-tokens.test.cjs": "// t\n",
        "tests/ui-lab.test.cjs": "// t\n",
        "tests/usage-detail-e2e.test.cjs": "// t\n",
        "tests/fastfetch-e2e.test.cjs": "// t\n",
        "tests/enhance-context-security.test.cjs": "// t\n",
        "tests/model-puller-enhance-context.test.cjs": "// t\n",
        "tests/quota-detail.test.cjs": "// t\n",
        "tests/sysmon-client.test.cjs": "// t\n",
        # fam_overlay python_patterns 桩
        "tests/test_plugin_package.py": "# t\n",
        "tests/test_plugin_runtime.py": "# t\n",
        "tests/test_ui_consistency.py": "# t\n",
        "tests/test_ui_lab_build.py": "# t\n",
        "tests/test_mobile_userscript_build.py": "# t\n",
        "tests/test_check_all.py": "# t\n",
        "tests/test_deploy_hot.py": "# t\n",
        "tests/test_hot3_r2_requests.py": "# t\n",
        "tests/test_hot3_r2_rollback.py": "# t\n",
        "tests/test_hot3_r2_recovery.py": "# t\n",
        "tests/test_hot3_r2_gc.py": "# t\n",
        "tests/test_hot3_r2_adversarial.py": "# t\n",
        "tests/test_hot3_r2_perf.py": "# t\n",
        "tests/test_hot3_r2_edges.py": "# t\n",
        "tests/test_hot3_r2_crash_matrix.py": "# t\n",
        "tests/test_hot3_r2_soak.py": "# t\n",
        "tests/test_hot3_r2_stateful.py": "# t\n",
        "tests/test_hot3_r2_multiprocess.py": "# t\n",
        "tests/test_restart_notice.py": "# t\n",
        "tests/test_runtime_sync_guard.py": "# t\n",
        "tests/test_plugin_contract.py": "# t\n",
        # 稀释桩：不命中 fam_overlay 模式，防止小仓库默认阈值回退
        **{f"tests/overlay-pad-{i:02d}.test.cjs": "// pad\n" for i in range(30)},
        **{f"tests/misc-pad-{i:02d}.test.cjs": "// misc\n" for i in range(20)},
        **{f"tests/test_py_pad_{i:02d}.py": "# pad\n" for i in range(12)},
        # docs_only 用例的样本文件（无规则消费者，纯白名单路径）
        "specs/sample.md": "# spec\n",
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


class ImpactPlanOverlayRefineTests(unittest.TestCase):
    """按浮层分片细化 fam_overlay 选择的行为契约（specs/dev-loop-speed.md）。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.repo, self.base_sha = _init_overlay_repo(self._tmp.name)

    def _rules_with_node_ratio(self, ratio):
        rules = json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))
        rules["full_fallback_thresholds"]["max_node_ratio"] = ratio
        path = Path(self._tmp.name) / "rules.json"
        path.write_text(json.dumps(rules), encoding="utf-8")
        return path

    def test_clean_tree_carries_refine_keys(self):
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "NO_CHANGES")
        self.assertIsNone(plan["refine"])
        self.assertEqual(plan["refined_out_node"], [])

    def _tweak_alpha_with_product(self):
        """模拟正常工作流：改 00-alpha 分片并同步产物（拼接保持一致）。"""
        (self.repo / "src/overlay/00-alpha.js").write_text(OVERLAY_PART_A + "// tweak\n", encoding="utf-8")
        (self.repo / "overlay.js").write_text(
            OVERLAY_PART_A + "// tweak\n" + OVERLAY_PART_B + OVERLAY_PART_C, encoding="utf-8")

    def test_part_change_refines_overlay_selection(self):
        self._tweak_alpha_with_product()
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("fam_overlay", plan["matched_rules"])
        # 细化前浮层族选中 50 个；只有 overlay-d（依赖 05-beta，与 00-alpha 无交集）被排除
        self.assertEqual(plan["refine"], {"changed_parts": ["00-alpha.js"], "selected": 50, "excluded": 1})
        self.assertEqual(plan["refined_out_node"], ["tests/overlay-d.test.cjs"])
        self.assertNotIn("tests/overlay-d.test.cjs", plan["selected_node_files"])
        self.assertIn("tests/overlay-a.test.cjs", plan["selected_node_files"])
        self.assertIn("tests/overlay-b.test.cjs", plan["selected_node_files"])
        self.assertIn("tests/overlay-c.test.cjs", plan["selected_node_files"])
        self.assertEqual(plan["selection_skipped_node"], 70 - 49)
        summary = check_impact.format_plan_summary(plan)
        self.assertIn("[细化] 改动浮层分片 1 个（00-alpha.js）", summary)
        self.assertIn("浮层族选中 50 个 Node 测试", summary)
        self.assertIn("排除其中 1 个不依赖这些分片的，剩 49 个", summary)

    def test_part_change_without_product_sync_does_not_refine(self):
        # 只改分片没同步产物：产物变化不能由分片解释（拼接校验不过），保守不细化
        (self.repo / "src/overlay/00-alpha.js").write_text(OVERLAY_PART_A + "// tweak\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("fam_overlay", plan["matched_rules"])
        self.assertIsNone(plan["refine"])
        self.assertEqual(plan["refined_out_node"], [])
        self.assertIn("tests/overlay-d.test.cjs", plan["selected_node_files"])

    def test_product_only_change_does_not_refine(self):
        # 只手改产物（无分片变化）：不细化，浮层族照旧全选
        (self.repo / "overlay.js").write_text("// hand-edited\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("fam_overlay", plan["matched_rules"])
        self.assertIsNone(plan["refine"])
        self.assertEqual(plan["refined_out_node"], [])
        self.assertIn("tests/overlay-a.test.cjs", plan["selected_node_files"])
        self.assertIn("tests/overlay-d.test.cjs", plan["selected_node_files"])

    def test_build_overlay_change_falls_back_and_never_refines(self):
        # scripts/build_overlay.py 命中 full_fallback_globs（scripts/build_*.py）：直接全量，
        # 同时覆盖「拼接器变了不细化」与「早退路径 refine 键恒存在」
        (self.repo / "scripts").mkdir()
        (self.repo / "scripts/build_overlay.py").write_text("# changed\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "FULL_FALLBACK")
        self.assertIsNone(plan["refine"])
        self.assertEqual(plan["refined_out_node"], [])

    def test_refined_threshold_uses_post_refine_set(self):
        # max_node_ratio=0.71 介于细化前（50/70≈0.7143，会回退）与细化后（49/70=0.70）之间：
        # 同一阈值下，分片改动因细化降进阈值内（CHANGED），产物单变没有细化则回退
        self._tweak_alpha_with_product()
        plan = check_impact.plan_impact(self.repo, rules_path=self._rules_with_node_ratio(0.71))
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIsNotNone(plan["refine"])
        (self.repo / "src/overlay/00-alpha.js").write_text(OVERLAY_PART_A, encoding="utf-8")
        (self.repo / "overlay.js").write_text("// hand-edited\n", encoding="utf-8")
        plan2 = check_impact.plan_impact(self.repo, rules_path=self._rules_with_node_ratio(0.71))
        self.assertEqual(plan2["decision"], "FULL_FALLBACK")
        self.assertTrue(plan2["fallback_reason"].startswith("threshold_node_ratio:50/70"),
                        plan2["fallback_reason"])
        self.assertIsNone(plan2["refine"])

    def test_non_overlay_change_keeps_selection_identical(self):
        # 非浮层改动（纯文档）不触发细化，选择与旧逻辑逐项相同
        (self.repo / "specs/sample.md").write_text("# updated\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "DOCS_ONLY")
        self.assertEqual(plan["selected_node_files"], [])
        self.assertIsNone(plan["refine"])
        self.assertEqual(plan["refined_out_node"], [])

    def _rules_with_extra_rule(self):
        """真实规则表再加一条也选中 overlay-d 的规则（触发源另在 lib/ 下）。"""
        rules = json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))
        rules["rules"].append({
            "id": "fam_custom", "dependency_group": "custom", "source_globs": ["lib/custom.cjs"], "required_quick": [],
            "node_patterns": ["tests/overlay-d.test.cjs"], "python_patterns": [], "allow_empty_patterns": [],
            "reason": "测试用：另一个族也选中 overlay-d"})
        path = Path(self._tmp.name) / "rules-custom.json"
        path.write_text(json.dumps(rules), encoding="utf-8")
        return path

    def test_tests_also_selected_by_another_rule_are_never_refined_out(self):
        # 细化只动「仅由浮层族选中」的测试：同时被别的规则选中的文件要验的是别处的变化，
        # 不能因为它不依赖这次改的分片就被排除
        self._tweak_alpha_with_product()
        (self.repo / "lib").mkdir()
        (self.repo / "lib" / "custom.cjs").write_text("// changed\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo, rules_path=self._rules_with_extra_rule())
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertEqual(plan["matched_rules"], ["fam_custom", "fam_overlay"])
        self.assertIn("tests/overlay-d.test.cjs", plan["selected_node_files"], "别的规则选中的测试必须保留")
        self.assertEqual(plan["refined_out_node"], [])
        self.assertIsNone(plan["refine"])
        # 只改浮层分片时它才被排除（对照：同一个文件、同一份规则）
        (self.repo / "lib" / "custom.cjs").unlink()
        plan = check_impact.plan_impact(self.repo, rules_path=self._rules_with_extra_rule())
        self.assertEqual(plan["refined_out_node"], ["tests/overlay-d.test.cjs"])

    def test_a_changed_test_file_itself_is_never_refined_out(self):
        # 单测试改动把被改的测试自己选进来；它恰好只依赖别的分片时也不能被细化排除
        self._tweak_alpha_with_product()
        target = self.repo / "tests" / "overlay-d.test.cjs"
        target.write_text(target.read_text(encoding="utf-8") + "// tweak\n", encoding="utf-8")
        plan = check_impact.plan_impact(self.repo)
        self.assertEqual(plan["decision"], "CHANGED")
        self.assertIn("fam_single_test", plan["matched_rules"])
        self.assertIn("tests/overlay-d.test.cjs", plan["selected_node_files"], "被改的测试自己必须跑")
        self.assertEqual(plan["refined_out_node"], [])
        self.assertIsNone(plan["refine"])



class DocsOnlyDenylistContentTests(unittest.TestCase):
    """2.3-M10：denylist 删边后必须有红可落——受保护文档与技能面的 glob 逐项钉死。"""

    def test_protected_doc_globs_stay_in_denylist(self):
        rules = json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))
        denylist = set(rules.get("docs_only_denylist") or ())
        for required in ("docs/rules/**", "docs/rules/repo-workflow.md",
                         ".zcode/skills/zcode-github-release/**", "specs/raxbox-performance.md",
                         "docs/performance/raxbox-performance-baseline.md"):
            self.assertIn(required, denylist, f"docs_only_denylist 缺受保护条目 {required}")


if __name__ == "__main__":
    unittest.main()
