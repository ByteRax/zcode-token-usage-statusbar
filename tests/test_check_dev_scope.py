# -*- coding: utf-8 -*-
"""scripts/check_all.py 的按需预检与快照链（RaxBox Dev Loop 2.0，S2）。

不变量（specs/dev-loop-speed.md「Dev Loop 2.0」）：
- 规则的 required_quick 真正决定预检范围：--dev 的计划没有任何阻塞项时只跑这些逻辑 id 的依赖闭包与常跑步骤；
  构建类逻辑 id 由 sync_plugin 整步满足，油猴脚本展开成四步。旧模式（--quick、完整检查、--changed、--gate）
  的预检永远是完整的一套。
- 规则点名、注册表不认识的逻辑 id 不被静默跳过：按完整预检执行，且结论不可能是 DEV_PASS。
- 快照贯穿全程：计划前、预检结束后、拿到锁后、测试后各取一次，相邻两次必须是同一棵树。计划之后、预检结束之前
  变了最多重算一次（新计划、新预检）；再变，或者等锁期间变了，就不起测试——新模式 STALE（6），旧模式 FAILED（1）。
- 报告如实区分范围：预检是完整还是按需、跳过了什么、每一步是被谁要求跑的、失败归谁、没验证的范围有多大。

被测模块必须是 test_check_all 加载的那一个实例（夹具的打桩都落在它上面）。
"""
import contextlib
import io
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import test_check_all as base  # noqa: E402  复用它的进程替身、假锁与 main() 夹具
import test_check_dev_gate as gate  # noqa: E402  复用替身计划的形状

check_all = base.check_all

USERSCRIPT_STEPS = ("build_mobile_userscript", "node-check-zusage-mobile.user.js",
                    "node-check-zusage-mobile.debug.user.js", "build_mobile_userscript_check")
UI_STEPS = ("check_ui_consistency", "ui_lab_build", "check_overlay_version")
# 主题包发布输入检查（scripts/theme_pkg.py check，specs/theme-on-demand.md §13）：规则只在主题输入改动时点名它，
# 与本次改动无关时同 UI／油猴步骤一样不跑，并如实列进 skipped
THEME_STEPS = ("theme_pkg_check",)


D1, D2, D3 = "1" * 64, "2" * 64, "3" * 64


def _snap(digest, ok=True):
    return {"ok": ok, "digest": digest, "head_sha": "c" * 40, "error": None if ok else "git_content_unreadable"}


class _ScopeFixture(base._MainFixture, base._HandlerLeakGuard, unittest.TestCase):
    maxDiff = None

    def setUp(self):
        super().setUp()
        # 保险丝：外部接缝必须都已被夹具替换成替身，否则用例会去拿真实的跨 worktree 互斥锁、算真实指纹
        for name in ("_acquire_heavy_lock", "_mkdtemp_bounded", "_snapshot", "_probe_node", "_probe_junit"):
            self.assertIsInstance(getattr(check_all, name), mock.Mock,
                                  f"{name} 没有被夹具打桩：被测模块与 test_check_all 不是同一个实例")

    _run = base.CheckAllMainTests._run

    def _plan(self, plan):
        return self._patch("_plan", return_value=plan)

    def _preflight(self, calls):
        """被启动的预检步骤 id，按启动顺序。根产物的语法检查合并成一个进程启动：那一次启动按它查的文件展开成各文件的步骤 id。"""
        table = {tuple(step[2]): step[3] for step in check_all.all_quick_steps(
            "node", Path(self._tmp.name) / check_all.USERSCRIPT_DIR)}
        ids = []
        for cmd in calls:
            if cmd[1:3] == ["-e", check_all.SYNTAX_BATCH_JS]:
                ids += ["node-check-" + name.replace("/", "__") for name in cmd[3:]]
            elif tuple(cmd) in table:
                ids.append(table[tuple(cmd)])
        return ids

    def _dev(self, argv=("--dev",)):
        """跑一次并读回 JSON 报告：参数已经由 _plan 钉好。返回 (退出码, 输出, 被启动的命令, 被启动的套件, 报告)。"""
        target = Path(self._scratch.name) / "report.json"
        code, out, calls, started, _ = self._run(list(argv) + ["--report-json", str(target)],
                                                 test_outputs=dict(base.GREEN))
        return code, out, calls, started, json.loads(target.read_text(encoding="utf-8"))


class ScopedPreflightTests(_ScopeFixture):
    # ---- 按需预检 ----

    def test_dev_runs_only_the_steps_the_rules_require(self):
        planner = self._plan(gate._dev_plan(risk="L2", quick=("build_pet",)))
        code, out, calls, started, report = self._dev()
        ran = self._preflight(calls)
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]), out)
        self.assertEqual(planner.call_args.kwargs, {"partial": True, "trust_green": False})
        # 构建类逻辑 id 由 sync_plugin 整步满足；两份插件副本是同一批文件的拷贝，依赖闭包带上 WorkBuddy 那份
        self.assertIn("sync_plugin", ran)
        self.assertIn("sync_workbuddy_plugin", ran)
        # 常跑步骤：根产物的语法检查与两道静态棘轮
        self.assertTrue({"agent_docs", "check_conventions"} <= set(ran), ran)
        self.assertTrue({"node-check-overlay.js", "node-check-inject-main.cjs", "node-check-pet-library.cjs",
                         "node-check-plugins__zcode-token-usage-statusbar__market-engine.cjs"} <= set(ran), ran)
        # 与这次改动无关的预检不跑
        for absent in UI_STEPS + USERSCRIPT_STEPS + THEME_STEPS:
            self.assertNotIn(absent, ran, "只跑计划要求的预检")
        self.assertIn("按需预检", out)
        self.assertIn("跳过", out)
        pre = report["preflight"]
        self.assertEqual((pre["scope"], pre["required_quick_ids"]), ("scoped", ["build_pet"]))
        self.assertEqual(pre["reasons"]["sync_plugin"], "quick:build_pet")
        self.assertEqual(pre["reasons"]["sync_workbuddy_plugin"], "requires:sync_plugin")
        self.assertEqual(pre["reasons"]["agent_docs"], "always")
        self.assertEqual(pre["reasons"]["check_conventions"], "always")
        self.assertEqual(sorted(pre["ran"]), sorted(ran))
        self.assertEqual(sorted(pre["skipped"]), sorted(UI_STEPS + USERSCRIPT_STEPS + THEME_STEPS))
        self.assertEqual(report["coverage"], {
            "preflight": "scoped", "tests": "subset",
            "unverified": {"preflight_steps": report["preflight"]["skipped"],
                           "node_files": report["discovered"]["node"] - report["selected"]["node"],
                           "python_files": report["discovered"]["python"] - report["selected"]["python"]}})
        self.assertEqual(report["verdict"], "DEV_PASS")

    def test_aliases_expand_to_every_step_that_satisfies_them(self):
        self._plan(gate._dev_plan(risk="L2", quick=("build_mobile_userscript", "build_overlay")))
        code, out, calls, _, report = self._dev()
        ran = self._preflight(calls)
        self.assertEqual(code, 0, out)
        self.assertTrue(set(USERSCRIPT_STEPS) <= set(ran), ran)
        self.assertIn("sync_plugin", ran)                                  # build_overlay：整步 sync_plugin
        self.assertIn("node-check-overlay.js", ran)
        for absent in ("check_ui_consistency", "ui_lab_build", "check_overlay_version"):
            self.assertNotIn(absent, ran, "别名只带来满足它的步骤；别的逻辑 id 各自独立")
        self.assertEqual(report["preflight"]["reasons"]["build_mobile_userscript"], "quick:build_mobile_userscript")
        self.assertEqual(report["preflight"]["reasons"]["node-check-zusage-mobile.user.js"], "quick:build_mobile_userscript")
        self.assertEqual(report["preflight"]["reasons"]["sync_plugin"], "quick:build_overlay")

    def test_each_logical_id_selects_itself(self):
        for step_id in ("check_ui_consistency", "ui_lab_build", "check_overlay_version", "agent_docs",
                        "node-check-pet-library.cjs"):
            with self.subTest(step_id=step_id):
                self._plan(gate._dev_plan(risk="L2", quick=(step_id,)))
                code, out, calls, _, report = self._dev()
                self.assertEqual(code, 0, out)
                self.assertIn(step_id, self._preflight(calls))
                self.assertEqual(report["preflight"]["required_quick_ids"], [step_id])

    def test_pure_docs_keep_only_the_always_steps(self):
        self._plan(gate._dev_plan("DOCS_ONLY", risk="L0", node=(), python=(), quick=()))
        code, out, calls, started, report = self._dev()
        ran = self._preflight(calls)
        self.assertEqual((code, started), (0, []), out)
        self.assertEqual(ran, [step[3] for step in check_all.syntax_commands("node")] + ["check_conventions", "agent_docs"])
        self.assertEqual(report["preflight"]["scope"], "scoped")
        self.assertEqual(report["coverage"]["tests"], "none")

    # ---- 未知逻辑 id：不静默跳过 ----

    def test_unknown_quick_id_runs_the_full_preflight_and_never_signs_dev_pass(self):
        for bad in (("build_nope",), ("",), ("build_pet", "build_nope")):
            with self.subTest(quick=bad):
                self._plan(gate._dev_plan(risk="L1", quick=bad))
                code, out, calls, started, report = self._dev()
                self.assertEqual((code, sorted(started)), (5, ["node-test", "python-test"]), out)
                self.assertEqual(len(self._preflight(calls)), len(check_all.all_quick_steps("node", "<临时目录>")),
                                 "规则点名了注册表不认识的步骤：按完整预检执行，一样不少")
                self.assertEqual(report["preflight"]["scope"], "full")
                self.assertEqual(report["verdict"], "FULL_REQUIRED")
                self.assertIn("unknown_quick_id:build_nope" if "build_nope" in bad else "unknown_quick_id:",
                              [item["reason"] for item in report["full_required_reasons"]])
                self.assertIn("注册表", out)

    def test_unknown_quick_id_is_visible_in_a_phase_plan(self):
        self._plan(gate._dev_plan(risk="L1", quick=("build_nope",)))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = check_all.main(["--plan", "--phase", "dev"], popen=None)
        self.assertEqual(code, 0)
        self.assertIn("[原因] unknown_quick_id:build_nope", out.getvalue())
        self.assertIn("FULL_REQUIRED", out.getvalue())

    def test_blocked_plans_keep_the_complete_preflight(self):
        self._plan(gate._dev_plan("FULL_FALLBACK", risk="L3", complete=False, blockers=gate.HIGH_RISK, quick=()))
        code, out, calls, _, report = self._dev()
        self.assertEqual(code, 5, out)
        self.assertEqual(len(self._preflight(calls)), len(check_all.all_quick_steps("node", "<临时目录>")))
        self.assertEqual(report["preflight"]["scope"], "full")
        self.assertNotIn("按需预检", out)

    def test_legacy_modes_keep_the_complete_preflight(self):
        every = len(check_all.all_quick_steps("node", "<临时目录>"))
        self._plan(base._canned_plan())
        code, out, calls, _, _ = self._dev(argv=("--changed",))
        self.assertEqual(code, 0, out)
        self.assertEqual(len(self._preflight(calls)), every, "--changed 的预检不变")
        self._plan(gate._dev_plan(risk="L1", quick=("build_pet",)))
        code, out, calls, _, report = self._dev(argv=("--gate",))
        self.assertEqual(code, 0, out)
        self.assertEqual(len(self._preflight(calls)), every, "--gate 是完整检查：预检也是完整的")
        self.assertEqual(report["preflight"]["scope"], "full")
        self._plan(base._canned_plan())
        code, out, calls, _, _ = self._dev(argv=("--quick",))
        self.assertEqual((code, len(self._preflight(calls))), (0, every))

    def test_scoped_preflight_failure_stops_before_later_steps_and_tests(self):
        self._plan(gate._dev_plan(risk="L2", quick=("build_pet", "build_mobile_userscript")))
        # 第 2 个被启动的预检步骤是 sync_plugin（第 1 个是合并后的根产物语法检查）：让它失败
        failing = [(0, base._syntax_batch_output()), (1, "构建校验失败: scripts/build_pet.py\n")]
        target = Path(self._scratch.name) / "report.json"
        code, out, calls, started, _ = self._run(["--dev", "--report-json", str(target)], quick_outputs=failing,
                                                 test_outputs=dict(base.GREEN))
        self.assertEqual((code, started), (1, []), out)
        ran = self._preflight(calls)
        self.assertIn("sync_plugin", ran)
        self.assertNotIn("build_mobile_userscript", ran, "必要预检失败：不启动后继步骤")
        self.assertIn("[失败] build_pet.py --check", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["failure_stage"]), ("FAILED", "preflight"))
        self.assertEqual([(item["id"], item["owner"]) for item in report["failed_steps"]],
                         [("sync_plugin", "build_pet.py --check")])
        self.assertEqual(report["coverage"]["tests"], "none")

    # ---- 快照链 ----

    def test_a_stable_tree_is_snapshotted_at_every_checkpoint(self):
        self._plan(gate._dev_plan(risk="L1"))
        code, out, _, started, report = self._dev()
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]), out)
        self.assertEqual(self.snapshot_mock.call_count, 4, "计划前、预检结束后、拿到锁后、测试后")
        self.assertEqual(report["snapshot_chain"],
                         {"plan": "d" * 64, "preflight": "d" * 64, "lock": "d" * 64, "final": "d" * 64, "replans": 0})
        self.assertNotIn("[重算]", out)

    def test_change_between_plan_and_end_of_preflight_replans_once(self):
        planner = self._plan(gate._dev_plan(risk="L1"))
        self.snapshot_mock.side_effect = [_snap(D1), _snap(D2), _snap(D2), _snap(D2), _snap(D2), _snap(D2)]
        code, out, calls, started, report = self._dev()
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]), out)
        self.assertEqual(planner.call_count, 2, "树变了：按新树重新计划，只重算一次")
        self.assertEqual(self._preflight(calls).count("sync_plugin"), 2, "预检按新计划重跑")
        self.assertIn("[重算]", out)
        self.assertEqual(report["snapshot_chain"]["replans"], 1)
        self.assertEqual((report["fingerprint_pre"], report["fingerprint_post"]), ("2" * 64, "2" * 64))
        self.assertEqual(report["verdict"], "DEV_PASS")

    def test_a_tree_that_keeps_changing_is_stale_and_runs_no_tests(self):
        planner = self._plan(gate._dev_plan(risk="L1"))
        self.snapshot_mock.side_effect = [_snap(D1), _snap(D2), _snap(D2), _snap(D3), _snap(D3), _snap(D3)]
        code, out, calls, started, report = self._dev()
        self.assertEqual((code, started), (6, []), out)
        self.assertEqual(planner.call_count, 2, "有界重算：只重算一次")
        self.assertIn("[结果] STALE（计划之后、预检结束之前工作树又变了", out)
        self.assertEqual((report["verdict"], report["failure_stage"], report["stale_at"]), ("STALE", "snapshot", "plan_to_preflight"))

    def test_change_while_waiting_for_the_lock_is_stale_before_any_test(self):
        self._plan(gate._dev_plan(risk="L1"))
        self.snapshot_mock.side_effect = [_snap(D1), _snap(D1), _snap(D2), _snap(D2)]
        code, out, _, started, report = self._dev()
        self.assertEqual((code, started), (6, []), out)
        self.assertIn("等锁期间", out)
        self.assertEqual((report["verdict"], report["stale_at"]), ("STALE", "lock_wait"))
        self.assertFalse(self.results_dir.exists(), "作废的结果不入库")

    def test_change_during_the_tests_is_still_detected(self):
        self._plan(gate._dev_plan(risk="L1"))
        self.snapshot_mock.side_effect = [_snap(D1), _snap(D1), _snap(D1), _snap(D2)]
        code, out, _, started, report = self._dev()
        self.assertEqual((code, sorted(started)), (6, ["node-test", "python-test"]), out)
        self.assertEqual((report["verdict"], report["stale_at"]), ("STALE", "tests"))

    def test_an_unavailable_fingerprint_at_any_checkpoint_is_never_signed(self):
        for index in range(4):
            with self.subTest(checkpoint=index):
                self._plan(gate._dev_plan(risk="L1"))
                chain = [_snap(D1)] * 4
                chain[index] = _snap(None, ok=False)
                # 测试后那一次取不到时没有前值可比，不取；拿锁后那一次取不到同理
                if index == 2:
                    chain = chain[:3]
                self.snapshot_mock.side_effect = chain
                code, out, _, _, report = self._dev()
                self.assertEqual(code, 6, out)
                self.assertEqual(report["verdict"], "STALE")
                self.assertNotIn("DEV PASS", out)
                self.assertNotIn("FULL PASS", out)
                self.assertFalse(self.results_dir.exists(), "没有指纹的结果不入库")

    def test_legacy_modes_report_the_same_mismatches_as_failed(self):
        self._plan(base._canned_plan())
        self.snapshot_mock.side_effect = [_snap(D1), _snap(D2), _snap(D2), _snap(D2), _snap(D3), _snap(D3)]
        code, out, calls, started, report = self._dev(argv=("--changed",))
        self.assertEqual((code, started), (1, []), out)
        self.assertIn("检查期间工作树发生了变化", out)
        self.assertEqual((report["verdict"], report["stale_at"]), ("FAILED", "lock_wait"))
        self.assertNotIn("STALE", out)


class ReportPathTests(_ScopeFixture):
    def test_report_json_refuses_to_write_into_git_internal_directories(self):
        def forbidden(*_args, **_kwargs):
            raise AssertionError("报告路径非法时不应启动任何子进程")

        def fake_git(root, args, timeout=30):
            if args[:1] == ["ls-files"]:
                return 0, b"README.md\0", b""
            return 0, b"/repo/.git\n", b""   # rev-parse --absolute-git-dir / --absolute-git-common-dir

        for target in ("/repo/.git/HEAD", "/repo/.git/config", "/repo/.git/worktrees/x/HEAD", "/repo/.git/hooks/pre-commit"):
            with self.subTest(target=target), mock.patch.object(check_all._impact, "_git_run", side_effect=fake_git), \
                    contextlib.redirect_stderr(io.StringIO()) as err:
                code = check_all.main(["--quick", "--report-json", target], popen=forbidden)
            self.assertEqual(code, 2)
            self.assertIn("拒绝写进 Git 内部目录", err.getvalue())
        # 仓库之外的普通文件照常可以：路径检查放行后才会去起子进程（这里被保险丝拦下）
        with mock.patch.object(check_all._impact, "_git_run", side_effect=fake_git), \
                contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(AssertionError):
                check_all.main(["--quick", "--report-json", "/tmp/report.json"], popen=forbidden)


class RegistryTests(unittest.TestCase):
    def test_every_required_quick_id_in_the_rules_is_resolvable(self):
        cfg = check_impact_rules()
        wanted = {qid for rule in cfg["rules"] for qid in rule.get("required_quick") or []}
        wanted |= {qid for special in cfg.get("single_test_specials", {}).values() for qid in special.get("required_quick") or []}
        known = set(check_all.quick_logical_ids())
        self.assertEqual(sorted(wanted - known), [], "规则点名了注册表不认识的预检步骤")
        self.assertTrue(wanted, "规则文件里要有 required_quick，否则这个契约空转")

    def test_registry_is_closed_and_acyclic(self):
        steps = {step[3] for step in check_all.all_quick_steps("node", "<临时目录>")}
        for logical, satisfied in check_all.QUICK_SATISFIED.items():
            if logical in steps:
                self.assertIn(logical, satisfied, "与步骤同名的逻辑 id 至少要带来它自己那一步")
            self.assertTrue(set(satisfied) <= steps, f"{logical} 指向不存在的步骤：{set(satisfied) - steps}")
        for step_id, requires in check_all.QUICK_REQUIRES.items():
            self.assertIn(step_id, steps)
            self.assertTrue(set(requires) <= steps, f"{step_id} 依赖不存在的步骤")
        for step_id in check_all.QUICK_ALWAYS:
            self.assertIn(step_id, steps)
        # 依赖闭包无环：沿 requires 走到底必然停
        for step_id in check_all.QUICK_REQUIRES:
            seen, queue = set(), [step_id]
            while queue:
                current = queue.pop()
                self.assertNotIn(current, seen, f"依赖成环：{step_id}")
                seen.add(current)
                queue.extend(check_all.QUICK_REQUIRES.get(current, ()))

    def test_selection_closure_and_unknown_handling(self):
        steps = check_all.all_quick_steps("node", "<临时目录>")
        every = {step[3] for step in steps}
        always = {step[3] for step in check_all.syntax_commands("node")} | set(check_all.QUICK_ALWAYS)
        self.assertEqual(set(check_all.select_quick_steps(None, steps)), always, "不给逻辑 id 也还有常跑步骤")
        self.assertEqual(set(check_all.select_quick_steps([], steps)), always)
        chosen = check_all.select_quick_steps(["build_pet", "build_mobile_userscript"], steps)
        # sync_plugin 的依赖闭包含独立转换验证（#953 起与同步同场，不得被静默拆开；内容钉在 test_check_all 的 2.2-M20）
        self.assertEqual(set(chosen), {"sync_plugin", "sync_workbuddy_plugin", "verify_js_transform"} | set(USERSCRIPT_STEPS) | always)
        self.assertTrue(set(chosen) <= every, "按需预检不会凭空多出步骤")
        self.assertEqual(check_all.unknown_quick_ids(["build_pet", "build_nope", "", None]), ["", "None", "build_nope"])
        self.assertEqual(check_all.unknown_quick_ids([]), [])
        self.assertTrue(set(check_all.quick_logical_ids()) <= every | set(check_all.QUICK_SATISFIED))


def check_impact_rules():
    return json.loads((ROOT / "scripts" / "check_impact_rules.json").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
