# -*- coding: utf-8 -*-
"""scripts/check_all.py 的 --dev / --gate / --plan --phase 新策略，与 scripts/check_impact.py 的部分选集
（partial=True）和风险等级（risk_level）的行为测试（RaxBox Dev Loop 2.0，S1）。

不变量（specs/dev-loop-speed.md「Dev Loop 2.0」）：
- --dev 绝不自动起全量：它执行的是「已证明的必要定向子集」；高风险、未知、闭包不完整一律 FULL_REQUIRED
  （退出码 5）。已选测试失败是 FAILED（1），不把失败藏进 FULL_REQUIRED；检查期间树变了是 STALE（6）。
- --gate 在有可信 anchor 与累计账本之前保守走完整检查，通过签 GATE_PASS（不是 FULL_PASS）；快车道只做影子判定。
- --plan --phase 只读：不建临时目录、不起子进程、不拿锁。
- 旧模式（无参 / --changed / --quick / --plan / --list / --guard）的决定、选集、输出与退出码不变：同一棵树上
  plan_impact 的旧字段在 partial=True 与缺省时逐一相等。
- 规则没写 risk 就按 L3：没有可信证据时不能降级。
"""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import test_check_all as base  # noqa: E402  复用它的进程替身、假锁与 main() 夹具（不继承：避免用例被收集两遍）

# 被测模块必须是 test_check_all 加载的那一个实例：_MainFixture 的全部打桩（进程、锁、指纹、结果库、信号处理器）
# 都落在它上面。另 load 一份会让打桩落空——用例会去拿真实的跨 worktree 互斥锁、算真实指纹，甚至往真实结果库写入
# 由假进程输出凑出来的 FULL_PASS 复用记录（2026-12-07 实测踩到，所幸没写进去）。
check_all = base.check_all
check_impact = check_all._impact

NO_WINDOW = 0x08000000 if os.name == "nt" else 0
# plan_impact 对旧调用方承诺不变的字段：partial=True 只许在其旁新增信息
LEGACY_PLAN_KEYS = ("decision", "fallback_reason", "selected_node_files", "selected_python_files", "matched_rules",
                    "dependency_groups", "required_quick_ids", "changed_files", "explain", "refined_out_node",
                    "refine", "base_ref", "base_sha", "merge_base", "head_sha")


def _git(repo, *args):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", LC_ALL="C")
    proc = subprocess.run(["git", "-C", str(repo)] + list(args), stdin=subprocess.DEVNULL, capture_output=True,
                          env=env, creationflags=NO_WINDOW)
    if proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {proc.stderr.decode('utf-8', 'replace')}")


def _pet_family_tests():
    """fam_pet 规则在真实仓库里命中的测试文件：迷你仓库照这份清单放桩，规则的模式才不会落空。"""
    rule = next(item for item in check_impact.load_rules()["rules"] if item["id"] == "fam_pet")
    node, python = check_impact.discover_test_files(ROOT)
    picked = {name for pattern in rule["node_patterns"] for name in node if check_impact.match_glob(name, pattern)}
    picked |= {name for pattern in rule["python_patterns"] for name in python if check_impact.match_glob(name, pattern)}
    return sorted(picked)


PET_TESTS = _pet_family_tests()
PET_NODE = sorted(name for name in PET_TESTS if name.endswith(".cjs"))
PET_PYTHON = sorted(name for name in PET_TESTS if name.endswith(".py"))


def _mini_repo(base_dir):
    """只带 fam_pet、纯文档与高风险入口的隔离临时 Git 仓库；fork/main 指向首个提交。"""
    repo = Path(base_dir) / "repo"
    repo.mkdir(parents=True)
    _git(repo, "init", "--quiet")
    _git(repo, "config", "user.name", "Dev Gate Test")
    _git(repo, "config", "user.email", "dev-gate@example.invalid")
    _git(repo, "config", "core.autocrlf", "false")
    files = {
        "README.md": "# readme\n",
        "docs/sample.md": "# doc\n",
        "src/pet/00-pet.cjs": "// pet\n",
        "pet-library.cjs": "// pet\n",
        "plugins/zcode-token-usage-statusbar/pet-library.cjs": "// pet\n",
        "inject-main.cjs": "// main\n",
        "tests/test_fixture_portability.py": "# t\n",   # 单测试改动带的可移植性哨兵
        "tests/test_test_file_layout.py": "# t\n",      # 与布局哨兵
        **{name: ("// t\n" if name.endswith(".cjs") else "# t\n") for name in PET_TESTS},
        # 占位：让选中占比低于回退阈值，阈值另有专门用例
        **{f"tests/overlay-pad-{i:02d}.test.cjs": "// pad\n" for i in range(40)},
        **{f"tests/test_pad_{i:02d}.py": "# pad\n" for i in range(20)},
    }
    for rel, content in files.items():
        target = repo / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    _git(repo, "add", ".")
    _git(repo, "commit", "--quiet", "-m", "base")
    _git(repo, "update-ref", "refs/remotes/fork/main", _git_sha(repo))
    return repo


def _git_sha(repo):
    proc = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], stdin=subprocess.DEVNULL, capture_output=True)
    return proc.stdout.decode("ascii").strip()


def _edit(repo, rel, text="// changed\n", remove=False):
    target = repo / rel
    if remove:
        target.unlink()
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")


def _rules_with(tmp_dir, mutate):
    """把真实规则文件按 mutate(规则字典) 改写后落到临时文件，返回路径。"""
    data = json.loads(check_impact.DEFAULT_RULES_PATH.read_text(encoding="utf-8"))
    mutate(data)
    target = Path(tmp_dir) / "rules.json"
    target.write_text(json.dumps(data), encoding="utf-8")
    return target


def _set_pet_risk(risk):
    def mutate(data):
        rule = next(item for item in data["rules"] if item["id"] == "fam_pet")
        rule["risk"] = risk
    return mutate


class PartialPlanTests(unittest.TestCase):
    """plan_impact(partial=True)：阻塞项旁边保留已证明的定向子集，旧字段与缺省调用逐一相等。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.repo = _mini_repo(self._tmp.name)

    def _both(self, **kwargs):
        return check_impact.plan_impact(self.repo, **kwargs), check_impact.plan_impact(self.repo, partial=True, **kwargs)

    def test_legacy_fields_are_identical_with_and_without_partial(self):
        # 旧 --changed / --plan 的决定、选集与解释不能因为新策略而变：逐场景对照
        first_node, first_py = PET_NODE[0], PET_PYTHON[0]
        scenarios = (
            ("宠物域改动", lambda: _edit(self.repo, "src/pet/00-pet.cjs")),
            ("宠物域改动＋高风险入口", lambda: (_edit(self.repo, "src/pet/00-pet.cjs"), _edit(self.repo, "inject-main.cjs"))),
            ("未知路径", lambda: _edit(self.repo, "rogue_module.cjs")),
            ("纯文档", lambda: _edit(self.repo, "docs/sample.md", "# updated\n")),
            ("单个 Node 测试", lambda: _edit(self.repo, first_node, "// edited\n")),
            ("删除测试", lambda: _edit(self.repo, first_node, remove=True)),
            ("文档＋宠物域", lambda: (_edit(self.repo, "docs/sample.md", "# updated\n"), _edit(self.repo, "src/pet/00-pet.cjs"))),
            ("已提交的宠物域改动", lambda: (_edit(self.repo, "src/pet/00-pet.cjs"), _git(self.repo, "add", "."),
                                           _git(self.repo, "commit", "--quiet", "-m", "edit"))),
        )
        for index, (label, action) in enumerate(scenarios):
            with self.subTest(label=label):
                self.repo = _mini_repo(Path(self._tmp.name) / f"case-{index}")
                action()
                legacy, partial = self._both()
                for key in LEGACY_PLAN_KEYS:
                    self.assertEqual(partial[key], legacy[key], f"{label}：{key} 在 partial=True 时变了")
                self.assertEqual(legacy, check_impact.plan_impact(self.repo), f"{label}：缺省调用要可重复")

    def test_a_high_risk_path_keeps_the_proven_subset_beside_the_blocker(self):
        _edit(self.repo, "src/pet/00-pet.cjs")
        _edit(self.repo, "inject-main.cjs")
        legacy, partial = self._both()
        self.assertEqual((partial["decision"], partial["fallback_reason"]), ("FULL_FALLBACK", "high_risk_path:inject-main.cjs (matched inject-main.cjs)"))
        self.assertEqual(partial["selected_node_files"], partial["discovered_node_files"], "旧字段照旧是全量发现集：partial 不改旧语义")
        dev = partial["dev"]
        self.assertFalse(dev["complete"])
        self.assertEqual([item["path"] for item in dev["blockers"]], ["inject-main.cjs"])
        self.assertEqual(dev["blockers"][0]["reason"], legacy["fallback_reason"])
        self.assertEqual(dev["selected_node_files"], PET_NODE, "宠物域的测试是这次改动的必要定向子集")
        self.assertEqual(dev["selected_python_files"], PET_PYTHON)
        self.assertEqual(dev["required_quick_ids"], sorted(set(rule_quick("fam_pet"))))
        self.assertEqual(partial["risk_level"], "L3")
        self.assertEqual(legacy["risk_level"], "L3", "风险等级与 partial 无关")

    def test_the_subset_is_the_union_and_every_blocker_is_listed(self):
        _edit(self.repo, "src/pet/00-pet.cjs")
        _edit(self.repo, "inject-main.cjs")
        _edit(self.repo, "rogue_module.cjs")
        _, partial = self._both()
        dev = partial["dev"]
        self.assertEqual([(item["path"], item["rule"]) for item in dev["blockers"]],
                         [("inject-main.cjs", "FULL_FALLBACK"), ("rogue_module.cjs", "FULL_FALLBACK")])
        self.assertIn("unmapped_path:rogue_module.cjs", [item["reason"] for item in dev["blockers"]])
        self.assertEqual(dev["selected_node_files"], PET_NODE)

    def test_threshold_overflow_only_signals_cost_for_dev(self):
        _edit(self.repo, "src/pet/00-pet.cjs")
        rules = _rules_with(self._tmp.name, lambda data: data["full_fallback_thresholds"].update(
            max_selected_ratio=0.0, max_node_ratio=0.0, max_py_ratio=0.0))
        legacy, partial = self._both(rules_path=rules)
        self.assertEqual((legacy["decision"], partial["decision"]), ("FULL_FALLBACK", "FULL_FALLBACK"))
        self.assertIn("threshold_total_ratio:", legacy["fallback_reason"])
        self.assertEqual(partial["fallback_reason"], legacy["fallback_reason"])
        dev = partial["dev"]
        self.assertTrue(dev["threshold_exceeded"], "占比超阈值只是性能收益不足")
        self.assertTrue(dev["complete"], "闭包本身是完整的：没有任何阻塞项")
        self.assertEqual(dev["selected_node_files"], PET_NODE)

    def test_risk_levels_default_to_the_highest_and_follow_annotations(self):
        _edit(self.repo, "docs/sample.md", "# updated\n")
        self.assertEqual(self._both()[1]["risk_level"], "L0", "纯文档白名单路径是 L0")
        self.repo = _mini_repo(Path(self._tmp.name) / "single")
        _edit(self.repo, PET_NODE[0], "// edited\n")
        partial = check_impact.plan_impact(self.repo, partial=True)
        self.assertEqual((partial["decision"], partial["risk_level"]), ("CHANGED", "L1"))
        self.assertTrue(partial["dev"]["complete"])
        self.repo = _mini_repo(Path(self._tmp.name) / "deleted")
        _edit(self.repo, PET_NODE[0], remove=True)
        partial = check_impact.plan_impact(self.repo, partial=True)
        self.assertEqual((partial["decision"], partial["risk_level"]), ("FULL_FALLBACK", "L3"), "删掉守卫用例是高风险")
        self.assertFalse(partial["dev"]["complete"])
        self.repo = _mini_repo(Path(self._tmp.name) / "pet")
        _edit(self.repo, "src/pet/00-pet.cjs")
        plain = check_impact.plan_impact(self.repo, partial=True)
        self.assertEqual((plain["decision"], plain["risk_level"]), ("CHANGED", "L3"), "规则没写 risk 就按 L3")
        annotated = check_impact.plan_impact(self.repo, partial=True, rules_path=_rules_with(self._tmp.name, _set_pet_risk("L2")))
        self.assertEqual(annotated["risk_level"], "L2")
        broken = check_impact.plan_impact(self.repo, partial=True, rules_path=_rules_with(self._tmp.name, _set_pet_risk("L9")))
        self.assertEqual(broken["risk_level"], "L3", "不认识的风险标注按最高档，不悄悄降级")

    def test_an_untrusted_base_leaves_nothing_to_run(self):
        for label, kwargs in (("缺失基线", {"base_ref": "refs/remotes/fork/nope"}),
                              ("非法基线", {"base_ref": "--output=x"})):
            with self.subTest(label=label):
                partial = check_impact.plan_impact(self.repo, partial=True, **kwargs)
                self.assertEqual(partial["decision"], "FULL_FALLBACK")
                self.assertEqual((partial["risk_level"], partial["dev"]["complete"]), ("L3", False))
                self.assertEqual((partial["dev"]["selected_node_files"], partial["dev"]["selected_python_files"]), ([], []))

    def test_no_changes_and_mixed_changes_carry_the_risk_of_the_highest_rule(self):
        clean = check_impact.plan_impact(self.repo, partial=True)
        self.assertEqual((clean["decision"], clean["risk_level"]), ("NO_CHANGES", "L0"))
        self.assertEqual((clean["dev"]["selected_node_files"], clean["dev"]["complete"]), ([], True))
        _edit(self.repo, "docs/sample.md", "# updated\n")
        _edit(self.repo, PET_NODE[0], "// edited\n")
        mixed = check_impact.plan_impact(self.repo, partial=True)
        self.assertEqual((mixed["decision"], mixed["risk_level"]), ("CHANGED", "L1"))

    def test_partial_plan_is_deterministic_and_serializable(self):
        _edit(self.repo, "src/pet/00-pet.cjs")
        _edit(self.repo, "inject-main.cjs")
        first = check_impact.plan_impact(self.repo, partial=True)
        second = check_impact.plan_impact(self.repo, partial=True)
        self.assertEqual(json.dumps(first, sort_keys=True), json.dumps(second, sort_keys=True))
        json.loads(json.dumps(first))

    def test_rule_risk_annotations_in_the_real_rules_file_are_valid(self):
        for rule in check_impact.load_rules()["rules"]:
            with self.subTest(rule=rule["id"]):
                self.assertIn(rule.get("risk", "L3"), ("L0", "L1", "L2", "L3"))


def rule_quick(rule_id):
    return next(item for item in check_impact.load_rules()["rules"] if item["id"] == rule_id).get("required_quick", ())


def _dev_plan(decision="CHANGED", risk="L1", complete=True, node=("tests/js-scan.test.cjs",),
              python=("tests/test_model_load.py",), blockers=(), quick=("sync_plugin",), threshold=False):
    """替身计划：旧字段沿用 test_check_all 的形状，另带 risk_level 与 dev 子字典（与 plan_impact 的返回一致）。"""
    plan = base._canned_plan(decision, node=node, python=python)
    plan["risk_level"] = risk
    plan["required_quick_ids"] = list(quick)
    plan["dev"] = {"complete": complete, "selected_node_files": list(node), "selected_python_files": list(python),
                   "blockers": list(blockers), "threshold_exceeded": threshold, "required_quick_ids": list(quick)}
    return plan


HIGH_RISK = [{"path": "inject-main.cjs", "rule": "FULL_FALLBACK", "reason": "high_risk_path:inject-main.cjs (matched inject-main.cjs)"}]


class DevGateModeTests(base._MainFixture, base._HandlerLeakGuard, unittest.TestCase):
    """check_all.main() 的 --dev / --gate：复用 test_check_all 的外部接缝夹具（进程、锁、指纹、结果库全部打桩），
    只看决策与执行集合。"""
    maxDiff = None

    def setUp(self):
        super().setUp()
        # 保险丝：外部接缝必须都已被夹具替换成替身，否则用例会去拿真实的跨 worktree 互斥锁、算真实指纹，
        # 甚至往真实结果库写入由假进程输出凑出来的 FULL_PASS 复用记录。任何一项不是替身，当场红掉
        for name in ("_acquire_heavy_lock", "_mkdtemp_bounded", "_snapshot", "_probe_node", "_probe_junit"):
            self.assertIsInstance(getattr(check_all, name), mock.Mock,
                                  f"{name} 没有被夹具打桩：被测模块与 test_check_all 不是同一个实例")

    _run = base.CheckAllMainTests._run
    _reuse_key = base.CheckAllMainTests._reuse_key
    _store_pass = base.CheckAllMainTests._store_pass

    def _plan(self, plan):
        return self._patch("_plan", return_value=plan)

    # ---- 参数 ----

    def test_help_names_the_new_modes_and_bad_combinations_are_usage_errors(self):
        proc = subprocess.run([sys.executable, "-B", str(ROOT / "scripts" / "check_all.py"), "--help"],
                              stdin=subprocess.DEVNULL, capture_output=True, timeout=60, creationflags=NO_WINDOW)
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", "replace"))
        help_text = proc.stdout.decode("utf-8", "replace")
        for flag in ("--dev", "--gate", "--phase", "--report-json"):
            self.assertIn(flag, help_text)
        self.assertEqual((check_all.FULL_REQUIRED_EXIT, check_all.STALE_EXIT), (5, 6))
        self._patch("_install_terminate_handlers")

        def forbidden(*_args, **_kwargs):
            raise AssertionError("参数非法时不应启动任何子进程")

        cases = [(["--dev", "--gate"], "不能同时使用"),
                 (["--dev", "--changed"], "不能同时使用"),
                 (["--dev", "--quick"], "不能同时使用"),
                 (["--gate", "--full"], "不能同时使用"),
                 (["--dev", "--list"], "不能与 --list 同用"),
                 (["--plan", "--phase", "dev", "--list"], "不能与 --list 同用"),
                 (["--phase", "dev"], "--phase 只配合 --plan"),
                 (["--plan", "--phase", "release"], "invalid choice"),
                 (["--dev", "--fresh"], "--fresh 只对完整检查或 --gate 有意义"),
                 (["--dev", "--write-timings"], "--write-timings 只配合完整检查使用"),
                 (["--gate", "--base", "HEAD"], "不能用 HEAD"),
                 (["--gate", "--base", "head"], "不能用 HEAD"),
                 (["--dev", "--base", "fork/main", "--list"], "不能与 --list 同用")]
        for argv, message in cases:
            with self.subTest(argv=argv), contextlib.redirect_stderr(io.StringIO()) as err:
                try:
                    code = check_all.main(list(argv), popen=forbidden)
                except SystemExit as exc:
                    code = exc.code
                self.assertEqual(code, 2)
                self.assertIn(message, err.getvalue())
        # 合法搭配：dev 可用 --base HEAD 迭代，可带 --baseline / --rerun-failed / --report-json / --profile
        self._plan(_dev_plan())
        code, out, calls, started, _ = self._run(["--dev", "--base", "HEAD", "--rerun-failed"], test_outputs=dict(base.GREEN))
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]), out)

    # ---- --dev ----

    def test_dev_runs_the_selected_subset_and_signs_dev_pass_for_low_risk(self):
        pinned = self._plan(_dev_plan(risk="L1"))
        target = Path(self._scratch.name) / "dev.json"
        code, out, calls, started, _ = self._run(["--dev", "--base", "fork/main", "--report-json", str(target)], test_outputs=dict(base.GREEN))
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]), out)
        pinned.assert_called_once_with("fork/main", partial=True, trust_green=False)
        node_cmd, = [c for c in calls if "--test" in c]
        self.assertEqual(node_cmd[-1], "tests/js-scan.test.cjs", "只跑选中的文件，不起全量")
        self.assertIn("[风险] L1", out)
        self.assertIn("[结果] DEV PASS（只验证了选中的测试：Node 1、Python 1；不是全量通过，不是合并证据）", out)
        self.assertNotIn("FULL PASS", out)
        self.assertNotIn("FULL_REQUIRED", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["requested_mode"], report["effective_mode"], report["complete"]),
                         ("DEV_PASS", "dev", "dev", True))
        self.assertEqual((report["risk_level"], report["merge_evidence"], report["phase"]), ("L1", False, "dev"))
        self.assertEqual(report["selected"], {"node": 1, "python": 1})
        self.assertEqual(set(report["timing"]), {"wall_total", "plan", "preflight", "lock_wait", "test", "cleanup"})
        self.assertEqual(report["full_required_reasons"], [])
        self.assertFalse(self.results_dir.exists(), "DEV_PASS 不是全量通过：不入复用库")

    def test_dev_high_risk_still_runs_the_proven_subset_but_requires_a_full_run(self):
        plan = _dev_plan("FULL_FALLBACK", risk="L3", complete=False, blockers=HIGH_RISK)
        self._plan(plan)
        target = Path(self._scratch.name) / "dev.json"
        code, out, calls, started, _ = self._run(["--dev", "--report-json", str(target)], test_outputs=dict(base.GREEN))
        self.assertEqual((code, sorted(started)), (5, ["node-test", "python-test"]), out)
        node_cmd, = [c for c in calls if "--test" in c]
        self.assertEqual(node_cmd[-1], "tests/js-scan.test.cjs", "跑的是必要定向子集，绝不是全量发现集")
        self.assertIn("[风险] L3", out)
        self.assertIn("[结果] FULL_REQUIRED（high_risk_path:inject-main.cjs (matched inject-main.cjs)）", out)
        self.assertIn("[全量] --dev 给不出这份改动的合并证据", out)
        self.assertNotIn("合并/部署前需要 --gate", out, "12-11 口径：提交/合并前不跑全量门禁，--dev 的提示不得再说合并前需要 --gate")
        self.assertNotIn("FULL PASS", out)
        self.assertNotIn("DEV PASS", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["complete"]), ("FULL_REQUIRED", True))
        reasons = [item["reason"] for item in report["full_required_reasons"]]
        self.assertEqual(reasons[0], "high_risk_path:inject-main.cjs (matched inject-main.cjs)", "阻塞项原样入报告")
        self.assertIn("risk:L3", reasons, "命中规则的风险同样入报告")
        self.assertEqual((report["selected"]["node"], report["selected"]["python"]), (1, 1))
        self.assertFalse(self.results_dir.exists())

    def test_dev_with_nothing_proven_to_run_does_prechecks_only(self):
        self._plan(_dev_plan("FULL_FALLBACK", risk="L3", complete=False, node=(), python=(),
                             blockers=[{"path": "inject-main.cjs", "rule": "FULL_FALLBACK", "reason": "high_risk_path:inject-main.cjs (matched inject-main.cjs)"}]))
        code, out, calls, started, _ = self._run(["--dev"], test_outputs=dict(base.GREEN))
        self.assertEqual((code, started), (5, []), out)
        self.assertFalse([c for c in calls if "--test" in c or base._is_python_test(c)], "没有已证明的测试就不起测试进程")
        self.assertEqual(len(calls), len(check_all.SYNTAX_TARGETS) + len(check_all.consistency_commands()) + 4, "预检照常全跑")
        self.lock_mock.assert_not_called()
        self.assertIn("[结果] FULL_REQUIRED（high_risk_path:inject-main.cjs (matched inject-main.cjs)）：没有已证明的定向测试可跑", out)
        self.assertNotIn("FULL PASS", out)

    def test_dev_failure_is_failed_not_hidden_behind_full_required(self):
        self._plan(_dev_plan("FULL_FALLBACK", risk="L3", complete=False, blockers=HIGH_RISK))
        red = {"node-test": (1, base.TAP), "python-test": (0, base.GREEN["python-test"][1])}
        code, out, _, started, _ = self._run(["--dev"], test_outputs=red)
        self.assertEqual((code, sorted(started)), (1, ["node-test", "python-test"]))
        self.assertIn("[结果] FAILED", out)
        self.assertNotIn("FULL_REQUIRED（", out.split("[结果]")[1])
        # L1 也一样：失败就是失败
        self._plan(_dev_plan(risk="L1"))
        code, out, _, _, _ = self._run(["--dev"], test_outputs=red)
        self.assertEqual(code, 1)
        self.assertIn("[结果] FAILED", out)

    def test_dev_never_reuses_a_stored_full_pass(self):
        self._store_pass(run_id="old-run")
        self._plan(_dev_plan())
        code, out, calls, started, _ = self._run(["--dev"], test_outputs=dict(base.GREEN))
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]))
        self.assertNotIn("复用", out)
        self.lock_mock.assert_called_once_with("dev", check_all.DEV_LOCK_TIMEOUT_S)

    def test_dev_no_changes_is_not_a_pass(self):
        self._plan(_dev_plan("NO_CHANGES", risk="L0", node=(), python=(), complete=True))
        code, out, calls, started, _ = self._run(["--dev"])
        self.assertEqual((code, calls, started), (5, [], []))
        self.assertIn("[结果] NO_CHANGES", out)
        self.assertIn("FULL_REQUIRED", out)
        self.assertNotIn("PASS", out)
        self.mkdtemp_mock.assert_not_called()
        self.lock_mock.assert_not_called()

    def test_dev_docs_only_is_l0_and_runs_prechecks_only(self):
        self._plan(_dev_plan("DOCS_ONLY", risk="L0", node=(), python=()))
        target = Path(self._scratch.name) / "docs.json"
        code, out, calls, started, _ = self._run(["--dev", "--report-json", str(target)])
        self.assertEqual((code, started), (0, []), out)
        # 只跑预检；范围按计划点名的预检来（这份替身计划点名 sync_plugin）：九个语法检查 + sync_plugin 及其依赖
        # sync_workbuddy_plugin + 两道常跑的静态棘轮。按需预检的规则见 test_check_dev_scope
        self.assertEqual(len(calls), len(check_all.SYNTAX_TARGETS) + 4)
        self.lock_mock.assert_not_called()
        self.assertIn("[风险] L0", out)
        self.assertIn("[结果] DEV PASS（L0 纯文档：只跑了预检；不是行为回归，不是全量通过）", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["risk_level"]), ("DEV_PASS", "L0"))

    def test_dev_waits_briefly_for_the_lock_and_reports_blocking(self):
        self._plan(_dev_plan())
        code, *_ = self._run(["--dev", "--lock-timeout", "3"], test_outputs=dict(base.GREEN))
        self.assertEqual(code, 0)
        self.assertEqual(self.lock_mock.call_args, mock.call("dev", 3.0))
        self._patch("_acquire_heavy_lock", side_effect=check_all._runtime.LockError("占用超时"))
        code, out, _, started, _ = self._run(["--dev"], test_outputs=dict(base.GREEN))
        self.assertEqual((code, started), (4, []))
        self.assertIn("[结果] BLOCKED", out)

    def test_dev_on_a_tree_that_changes_during_the_run_is_stale(self):
        self._plan(_dev_plan())
        # --dev 不尝试复用：计划前、预检后、拿锁后三次相同，测试后那一次不同——测试期间树被改了
        self.snapshot_mock.side_effect = [{"ok": True, "digest": "1" * 64, "head_sha": "c" * 40}] * 3 + [{"ok": True, "digest": "2" * 64, "head_sha": "c" * 40}]
        target = Path(self._scratch.name) / "stale.json"
        code, out, _, started, _ = self._run(["--dev", "--report-json", str(target)], test_outputs=dict(base.GREEN))
        self.assertEqual((code, sorted(started)), (6, ["node-test", "python-test"]), out)
        self.assertIn("[结果] STALE", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["complete"]), ("STALE", False))

    def test_dev_without_a_fingerprint_cannot_sign_any_green(self):
        self._plan(_dev_plan())
        self.snapshot_mock.side_effect = None
        self.snapshot_mock.return_value = {"ok": False, "digest": None, "head_sha": "c" * 40, "error": "git_content_unreadable"}
        code, out, _, started, _ = self._run(["--dev"], test_outputs=dict(base.GREEN))
        self.assertEqual((code, sorted(started)), (6, ["node-test", "python-test"]), out)
        self.assertIn("[结果] STALE", out)
        self.assertIn("取不到工作树指纹", out)
        # 高风险也一样：证据不可验证时是 STALE，原因清单照留
        self._plan(_dev_plan("FULL_FALLBACK", risk="L3", complete=False, blockers=HIGH_RISK))
        code, out, _, _, _ = self._run(["--dev"], test_outputs=dict(base.GREEN))
        self.assertEqual(code, 6)
        self.assertIn("high_risk_path:inject-main.cjs", out)

    # ---- --gate ----

    def test_gate_runs_the_full_discovery_and_signs_gate_pass(self):
        self._plan(_dev_plan(risk="L1"))
        target = Path(self._scratch.name) / "gate.json"
        code, out, calls, started, _ = self._run(["--gate", "--base", "fork/main", "--report-json", str(target)], test_outputs=dict(base.GREEN))
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]), out)
        node_cmd, = [c for c in calls if "--test" in c]
        test_files = [part for part in node_cmd if part.startswith("tests/") and part.endswith(".test.cjs")]
        self.assertEqual(sorted(test_files), sorted(check_all.relative_test_paths(check_all.node_test_files())),
                         "没有可信账本之前 gate 保守跑完整发现集")
        py_cmd, = [c for c in calls if base._is_python_test(c)]
        self.assertEqual(py_cmd[4:], check_all._impact.discover_test_files(check_all.ROOT)[1])
        self.assertIn("[阶段] gate · 风险 L1", out)
        self.assertIn("[快车道] 影子判定：具备资格", out)
        self.assertIn("影子", out)
        self.assertIn("[结果] GATE PASS（经完整检查", out)
        self.assertNotIn("FULL PASS", out)
        self.lock_mock.assert_called_once_with("gate", check_all.DEFAULT_LOCK_TIMEOUT_S)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["requested_mode"], report["effective_mode"], report["complete"]),
                         ("GATE_PASS", "gate", "full", True))
        self.assertEqual(report["gate"]["via"], "full")
        self.assertEqual((report["gate"]["fast_gate"]["mode"], report["gate"]["fast_gate"]["enabled"]), ("shadow", False))
        self.assertTrue(report["gate"]["fast_gate"]["eligible"])

    def test_gate_shadow_names_why_the_fast_lane_is_closed(self):
        self._plan(_dev_plan("FULL_FALLBACK", risk="L3", complete=False, blockers=HIGH_RISK))
        target = Path(self._scratch.name) / "gate.json"
        code, out, _, started, _ = self._run(["--gate", "--report-json", str(target)], test_outputs=dict(base.GREEN))
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]), out)
        self.assertIn("[快车道] 影子判定：不具备资格", out)
        fast = json.loads(target.read_text(encoding="utf-8"))["gate"]["fast_gate"]
        self.assertFalse(fast["eligible"])
        self.assertTrue(any(item.startswith("risk:L3") for item in fast["reasons"]), fast["reasons"])
        self.assertTrue(any("high_risk_path:inject-main.cjs" in item for item in fast["reasons"]), fast["reasons"])

    def test_gate_reuses_a_fresh_full_pass_and_fresh_forces_a_real_run(self):
        self._plan(_dev_plan(risk="L1"))
        self._store_pass(run_id="old-run")
        target = Path(self._scratch.name) / "reused.json"
        code, out, calls, started, _ = self._run(["--gate", "--report-json", str(target)], test_outputs={})
        self.assertEqual((code, calls, started), (0, [], []), out)
        self.assertIn("[结果] GATE PASS（复用 run-id=old-run 的完整检查结果", out)
        self.assertIn("--fresh 可强制重跑", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["executed"]), ("GATE_PASS", False))
        code, out, _, started, _ = self._run(["--gate", "--fresh"], test_outputs=dict(base.GREEN))
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]), out)
        self.assertNotIn("复用", out)

    def test_gate_verdicts_and_exit_codes(self):
        self._plan(_dev_plan("NO_CHANGES", risk="L0", node=(), python=()))
        code, out, calls, started, _ = self._run(["--gate"])
        self.assertEqual((code, calls, started), (5, [], []))
        self.assertIn("[结果] NO_CHANGES", out)
        self.assertNotIn("GATE PASS", out)
        red = {"node-test": (1, base.TAP), "python-test": (0, base.GREEN["python-test"][1])}
        self._plan(_dev_plan(risk="L1"))
        code, out, _, _, _ = self._run(["--gate"], test_outputs=red)
        self.assertEqual(code, 1)
        self.assertIn("[结果] FAILED", out)
        # 完整检查取五次指纹：计划前、复用快路径、预检后、拿锁后、测试后；最后一次不同
        self.snapshot_mock.side_effect = [{"ok": True, "digest": "1" * 64, "head_sha": "c" * 40}] * 4 + [
            {"ok": True, "digest": "2" * 64, "head_sha": "c" * 40}]
        code, out, _, _, _ = self._run(["--gate"], test_outputs=dict(base.GREEN))
        self.assertEqual(code, 6, out)
        self.assertIn("[结果] STALE", out)
        self.snapshot_mock.side_effect = None
        self._patch("_acquire_heavy_lock", side_effect=check_all._runtime.LockError("占用超时"))
        code, out, _, started, _ = self._run(["--gate"], test_outputs=dict(base.GREEN))
        self.assertEqual((code, started), (4, []))

    def test_a_real_gate_full_run_is_stored_as_a_full_pass(self):
        self._plan(_dev_plan(risk="L1"))
        code, *_ = self._run(["--gate"], test_outputs=dict(base.GREEN))
        self.assertEqual(code, 0)
        record = json.loads((self.results_dir / (self._reuse_key() + ".json")).read_text(encoding="utf-8"))
        self.assertEqual((record["report"]["verdict"], record["report"]["complete"], record["report"]["issued_as"]),
                         ("FULL_PASS", True, "gate"), "gate 真跑的完整检查就是一次全量通过：缺省基线与复用都认它")

    # ---- 基线：新策略固定在目标分支，不取本机「最近一次绿全量」 ----

    def test_new_modes_never_take_a_local_green_record_as_the_base(self):
        """本机结果库里的「最近一次绿全量」来自别的会话、别的提交：新策略拿它当基线，别人合进来的改动就会算成
        本次的（风险被抬高、计划随机器状态漂移）。旧 --changed 照旧先试绿全量记录。"""
        green = [{"head_sha": "a" * 40, "dirty_paths": []}]
        with mock.patch.object(check_all, "_green_bases", return_value=green) as bases, \
                mock.patch.object(check_all._impact, "plan_impact", return_value=_dev_plan()) as planner:
            check_all._plan(None, partial=True, trust_green=False)
            check_all._plan(None, trust_green=False)
            bases.assert_not_called()
            self.assertEqual([call.kwargs for call in planner.call_args_list],
                             [{"base_ref": None, "partial": True}, {"base_ref": None}])
            planner.reset_mock()
            check_all._plan("b" * 40, trust_green=False)          # 显式 --base：原样交给 plan_impact
            bases.assert_not_called()
            planner.assert_called_once_with(check_all.ROOT, base_ref="b" * 40)
            planner.reset_mock()
            check_all._plan(None)                                  # 旧 --changed：没给 --base 时先试绿全量记录
            bases.assert_called_once_with()
            planner.assert_called_once_with(check_all.ROOT, base_ref="a" * 40)

    def test_each_mode_asks_for_the_base_its_policy_allows(self):
        planner = self._plan(_dev_plan())
        for argv, expected in ((["--dev"], ((None,), {"partial": True, "trust_green": False})),
                               (["--gate"], ((None,), {"trust_green": False})),
                               (["--changed"], ((None,), {}))):
            with self.subTest(argv=argv):
                planner.reset_mock()
                code, out, _, _, _ = self._run(argv, test_outputs=dict(base.GREEN))
                self.assertEqual(code, 0, out)
                self.assertEqual((planner.call_args.args, planner.call_args.kwargs), expected)
        for argv in (["--dev", "--base", "HEAD"], ["--gate", "--base", "fork/main"]):
            with self.subTest(argv=argv):
                planner.reset_mock()
                self._run(argv, test_outputs=dict(base.GREEN))
                self.assertEqual(planner.call_args.args, (argv[-1],))
                self.assertIs(planner.call_args.kwargs["trust_green"], False)

    # ---- --plan --phase ----

    def test_plan_phase_dev_is_read_only_and_explains_the_verdict(self):
        def forbidden(*_args, **_kwargs):
            raise AssertionError("--plan 不应起任何子进程")

        self._patch("_mkdtemp_bounded", side_effect=AssertionError("--plan 不建临时目录"))
        self.lock_mock.side_effect = AssertionError("--plan 不拿锁")
        target = Path(self._scratch.name) / "plan-dev.json"
        high = self._plan(_dev_plan("FULL_FALLBACK", risk="L3", complete=False, blockers=HIGH_RISK))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(check_all.main(["--plan", "--phase", "dev", "--base", "fork/main", "--report-json", str(target)],
                                            popen=forbidden), 0)
        high.assert_called_once_with("fork/main", partial=True, trust_green=False)
        text = out.getvalue()
        self.assertIn("[阶段] dev · 风险 L3", text)
        self.assertIn("[定向] Node 1/3 · Python 1/2（必要定向子集，不证明覆盖）", text)
        self.assertIn("[结论] 通过也只是 FULL_REQUIRED（退出码 5）", text)
        expected = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((expected["mode"], expected["phase"], expected["verdict"]), ("plan", "dev", "PLAN_ONLY"))
        self.assertEqual((expected["expected"]["verdict"], expected["expected"]["exit_code"]), ("FULL_REQUIRED", 5))
        self.assertEqual(expected["expected"]["full"], False)
        low = self._plan(_dev_plan(risk="L1"))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(check_all.main(["--plan", "--phase", "dev"], popen=forbidden), 0)
        text = out.getvalue()
        self.assertIn("[定向] Node 1/3 · Python 1/2（已证明的完整闭包）", text)
        self.assertIn("[结论] 通过签 DEV_PASS（只对选中范围有效，不是合并证据）", text)

    def test_plan_phase_gate_is_read_only_and_says_it_runs_the_full_check(self):
        def forbidden(*_args, **_kwargs):
            raise AssertionError("--plan 不应起任何子进程")

        self.lock_mock.side_effect = AssertionError("--plan 不拿锁")
        planner = self._plan(_dev_plan(risk="L1"))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(check_all.main(["--plan", "--phase", "gate", "--base", "fork/main"], popen=forbidden), 0)
        planner.assert_called_once_with("fork/main", trust_green=False)
        text = out.getvalue()
        self.assertIn("[阶段] gate · 风险 L1", text)
        self.assertIn("[快车道] 影子判定：具备资格", text)
        self.assertIn("[执行] 完整检查", text)
        self.assertIn("通过签 GATE_PASS", text)

    def test_plain_plan_keeps_its_legacy_shape(self):
        pinned = self._plan(base._canned_plan())
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(check_all.main(["--plan"], popen=None), 0)
        pinned.assert_called_once_with(None)
        self.assertNotIn("[阶段]", out.getvalue())
        self.assertIn("[计划] CHANGED", out.getvalue())


if __name__ == "__main__":
    unittest.main()
