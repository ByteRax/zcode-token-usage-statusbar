# -*- coding: utf-8 -*-
"""scripts/check_agent_docs.py 的回归：仓库自身相对基线不增长（棘轮，基线只降不升），外加每个检查与棘轮的
工作方式在夹具上正反各验一次。

夹具用 mock 顶掉 tracked_files，不依赖 git；正例必须报出对应检查名，反例必须零违规——
检查被改坏（永远不报或乱报）时这里变红；棘轮被改坏（能被跨文件抵消、能把上限抬回去、能豁免根文件体量）时同样变红。
"""
import io
import json
import ntpath
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

cad = load_module("check_agent_docs_under_test", ROOT / "scripts" / "check_agent_docs.py")


def _checks(found, name):
    return [v for v in found if v["check"] == name]


class _FixtureMixin:
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="agent-docs-"))
        self.addCleanup(shutil.rmtree, str(self.tmp), True)

    def write(self, files):
        for rel, text in files.items():
            path = self.tmp / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(text.encode("utf-8"))
        patcher = mock.patch.object(cad, "tracked_files", return_value=sorted(files))
        patcher.start()
        self.addCleanup(patcher.stop)
        return str(self.tmp)


class RepoRatchetTests(unittest.TestCase):
    """仓库自身：指令文本相对基线只降不升；基线只许承载清零成本高的存量。"""

    def test_repo_instruction_docs_do_not_grow_past_the_baseline(self):
        with mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            code = cad.main([])
        self.assertEqual(0, code, "代理面向文本相对基线有新增违规：\n" + "\n".join(
            line for line in out.getvalue().split("\n") if "【新增】" in line or line.startswith("agent-docs:")))

    def test_every_check_only_emits_the_names_registered_for_its_group(self):
        found = cad.run_all(str(ROOT))
        self.assertTrue(found)
        self.assertEqual(set(), {v["check"] for v in found} - set(cad.ALL_CHECKS))
        self.assertEqual(set(cad.ALL_CHECKS), {c for names in cad.GROUP_CHECKS.values() for c in names})
        self.assertTrue(set(cad.STRICT_CHECKS) <= set(cad.ALL_CHECKS))

    def test_real_baseline_exempts_only_debt_that_is_expensive_to_clear_and_pins_every_file(self):
        baseline = cad.load_baseline(str(ROOT / cad.BASELINE_RELPATH))
        for check, per_file in baseline["violations"].items():
            self.assertIn(check, ("volatile_fact", "duplicate_sentence", "duplicate_block"), "基线不得豁免改起来便宜的检查")
            for rel in per_file:
                self.assertTrue((ROOT / rel).is_file(), "基线登记的文件已不存在，应删掉这条存量：%s" % rel)
        self.assertEqual({rel for rel, _ in cad.instruction_files(str(ROOT))}, set(baseline["max_bytes"]),
                         "每个指令文件都要在基线里有字节上限；新增、改名或删除指令文件后跑 --update-baseline")
        for rel, ceiling in baseline["max_bytes"].items():
            self.assertLessEqual(os.path.getsize(str(ROOT / rel)), ceiling, "%s 已超过基线上限" % rel)


class InstructionFilesTests(_FixtureMixin, unittest.TestCase):
    def test_tracked_but_deleted_files_are_not_scanned(self):
        # git ls-files 会列出「已跟踪但工作树里已删除」的路径：删除尚待提交的规则不能让检查器崩掉
        self.write({"AGENTS.md": "# 根\n"})
        with mock.patch.object(cad, "tracked_files", return_value=["AGENTS.md", ".zcode/rules/gone.md"]):
            self.assertEqual([("AGENTS.md", "root")], cad.instruction_files(str(self.tmp)))
            self.assertEqual([], cad.check_volatile_facts(str(self.tmp)))
            self.assertEqual([], cad.check_size_budgets(str(self.tmp), {".zcode/rules/gone.md": 10}))


class TrackedFilesFallbackTests(_FixtureMixin, unittest.TestCase):
    """不在 git 工作区里（源码包、git archive 导出）或目录只是落在别的仓库内部时退回目录遍历：
    否则指令文件清单为空，每项检查都在零个文件上空转成假绿。这里要验的是 tracked_files 本身，所以不走会把它顶掉的 write()。"""

    def put(self, files):
        for rel, text in files.items():
            path = self.tmp / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(text.encode("utf-8"))
        return str(self.tmp)

    def test_git_listing_is_used_when_the_root_is_the_repository_toplevel(self):
        root = self.put({"AGENTS.md": "# x\n", "docs/rules/a.md": "规则\n"})

        def fake(cmd, **_kw):
            if "rev-parse" in cmd:
                return root.encode("utf-8") + b"\n"
            return b"AGENTS.md\ndocs/rules/a.md\n"

        with mock.patch.object(cad.subprocess, "check_output", side_effect=fake) as out:
            self.assertEqual(["AGENTS.md", "docs/rules/a.md"], cad.tracked_files(root))
        self.assertEqual(2, out.call_count)

    def test_without_git_the_tree_is_walked_and_nested_worktrees_are_skipped(self):
        root = self.put({"AGENTS.md": "# x\n", "docs/rules/a.md": "规则\n", ".git/HEAD": "ref\n",
                         ".worktrees/other/AGENTS.md": "# 嵌套工作树\n", "__pycache__/x.pyc": "", "dist/a.js": ""})
        with mock.patch.object(cad.subprocess, "check_output", side_effect=OSError("no git")):
            self.assertEqual(["AGENTS.md", "docs/rules/a.md"], cad.tracked_files(root))
        self.assertEqual([("AGENTS.md", "root"), ("docs/rules/a.md", "reference")], cad.instruction_files(root))

    def test_a_root_inside_a_foreign_repository_walks_instead_of_trusting_its_index(self):
        root = self.put({"AGENTS.md": "# x\n"})
        with mock.patch.object(cad.subprocess, "check_output", return_value=b"/somewhere/else\n") as out:
            self.assertEqual(["AGENTS.md"], cad.tracked_files(root))
        self.assertEqual(1, out.call_count, "仓库归属不对时不该再问别处的索引")


class CliTests(_FixtureMixin, unittest.TestCase):
    def test_report_json_and_exit_codes(self):
        root = self.write({"AGENTS.md": "# 根\n\n见 v509 起。\n"})
        report = self.tmp / "report.json"
        with mock.patch("sys.stdout", new_callable=io.StringIO):
            code = cad.main(["--root", root, "--report", str(report)])
        self.assertEqual(1, code)                  # 没有基线＝全部必须为零
        data = json.loads(report.read_text(encoding="utf-8"))
        self.assertEqual(["volatile_fact"], sorted({v["check"] for v in data}))
        self.assertEqual([True], [v["over_baseline"] for v in data])
        clean = self.tmp / "clean"
        clean.mkdir()
        (clean / "AGENTS.md").write_text("# 根\n", encoding="utf-8")
        with mock.patch("sys.stdout", new_callable=io.StringIO):
            self.assertEqual(0, cad.main(["--root", str(clean)]))
        for bad_args in (["--only", "no-such-check"], ["--report", "x.json", "--update-baseline"],
                         ["--update-baseline", "--write-baseline"]):
            with self.assertRaises(SystemExit):
                cad.main(["--root", str(clean)] + bad_args)


ROOT_WITH_RULE = "# 根\n\n先读 `.zcode/rules/r.md`。\n"


class BaselineRatchetTests(_FixtureMixin, unittest.TestCase):
    """基线只降不升：逐 (检查, 文件) 对账、不跨文件抵消；改起来便宜的检查与根文件体量没有豁免。"""
    ROOT_DOC = "AGENTS.md"
    RULE = ".zcode/rules/r.md"

    def _run(self, files, baseline=None, *extra, **kw):
        root = self.write(files)
        path = (self.tmp / cad.BASELINE_RELPATH) if kw.get("default_path") else (self.tmp / "baseline.json")
        if baseline is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(baseline, ensure_ascii=False), encoding="utf-8")
        elif path.exists():
            path.unlink()
        out, err = io.StringIO(), io.StringIO()
        with mock.patch("sys.stdout", out), mock.patch("sys.stderr", err):
            code = cad.main(["--root", root] + ([] if kw.get("default_path") else ["--baseline", str(path)]) + list(extra))
        written = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
        return code, out.getvalue(), err.getvalue(), written

    def test_baseline_at_the_default_path_under_the_root_is_picked_up(self):
        code, out, err, _ = self._run({self.ROOT_DOC: "# 根\n\n见 v509 起。\n"},
                                      {"violations": {"volatile_fact": {self.ROOT_DOC: 1}}}, default_path=True)
        self.assertEqual(0, code, out + err)

    def test_count_within_baseline_passes_and_a_lower_count_is_reported_as_converged(self):
        code, out, err, _ = self._run({self.ROOT_DOC: "# 根\n\n见 v509 起。\n"}, {"violations": {"volatile_fact": {self.ROOT_DOC: 2}}})
        self.assertEqual(0, code, out + err)
        self.assertIn("[已收敛] volatile_fact\tAGENTS.md\t基线 2 → 现 1", out)
        self.assertIn("新增 0 条，基线内 1 条", out)

    def test_count_above_baseline_fails_with_old_and_new_numbers(self):
        code, out, err, _ = self._run({self.ROOT_DOC: "# 根\n\n见 v509 与 v516。\n"}, {"violations": {"volatile_fact": {self.ROOT_DOC: 1}}})
        self.assertEqual(1, code, out + err)
        self.assertEqual(1, out.count("【新增】vtag"))                      # 基线内的那一条不标新增
        self.assertIn("新增 1 条，基线内 1 条", out)

    def test_a_cleaned_file_does_not_pay_for_a_newly_dirty_file(self):
        files = {self.ROOT_DOC: ROOT_WITH_RULE, self.RULE: "# r\n\n自 v509 起。\n"}
        code, out, err, _ = self._run(files, {"violations": {"volatile_fact": {self.ROOT_DOC: 1}}})
        self.assertEqual(1, code, out + err)
        self.assertIn("volatile_fact\t.zcode/rules/r.md:3\t【新增】vtag", out)

    def test_only_scans_the_selected_group_and_leaves_other_baseline_entries_alone(self):
        files = {self.ROOT_DOC: ROOT_WITH_RULE, self.RULE: "# r\n\n自 v509 起。\n"}
        base = {"violations": {"volatile_fact": {self.RULE: 1}}}
        code, out, err, written = self._run(files, base, "--only", "size", "--update-baseline")
        self.assertEqual(0, code, out + err)
        self.assertNotIn("已收敛", out)
        self.assertEqual(base["violations"], written["violations"])

    def test_update_baseline_only_tightens(self):
        two = {self.ROOT_DOC: "# 根\n\n见 v509 与 v516。\n"}
        code, out, err, written = self._run({self.ROOT_DOC: "# 根\n\n见 v509 起。\n"},
                                             {"violations": {"volatile_fact": {self.ROOT_DOC: 2}}}, "--update-baseline")
        self.assertEqual(0, code, out + err)
        self.assertEqual({self.ROOT_DOC: 1}, written["violations"]["volatile_fact"])
        code, out, err, _ = self._run(two, written, "--update-baseline")
        self.assertEqual(2, code)
        self.assertIn("只允许收敛", err)
        self.assertEqual(written, json.loads((self.tmp / "baseline.json").read_text(encoding="utf-8")))
        code, out, err, written = self._run({self.ROOT_DOC: "# 根\n"}, written, "--update-baseline")
        self.assertEqual(0, code, out + err)
        self.assertEqual({}, written["violations"])              # 清零的条目从基线里消失

    def test_every_file_is_pinned_at_its_present_size_and_only_tightens(self):
        rule = "# r\n\n" + "规则" * 10
        size, root_size = len(rule.encode("utf-8")), len(ROOT_WITH_RULE.encode("utf-8"))
        code, out, err, written = self._run({self.ROOT_DOC: ROOT_WITH_RULE, self.RULE: rule}, None, "--write-baseline")
        self.assertEqual(0, code, out + err)
        self.assertEqual({self.RULE: size, self.ROOT_DOC: root_size}, written["max_bytes"])
        grown = rule + "又长了"
        code, out, err, _ = self._run({self.ROOT_DOC: ROOT_WITH_RULE, self.RULE: grown}, written)
        self.assertEqual(1, code, out + err)                                  # 离目标预算还很远，但比钉住的现长长：同样是新增
        self.assertIn("size_budget\t%s:-\t【新增】" % self.RULE, out)
        self.assertNotIn("超预算", out)
        code, out, err, _ = self._run({self.ROOT_DOC: ROOT_WITH_RULE, self.RULE: grown}, written, "--update-baseline")
        self.assertEqual(2, code)                                             # 只收敛：拒绝把上限抬回去
        self.assertEqual(written, json.loads((self.tmp / "baseline.json").read_text(encoding="utf-8")))
        code, out, err, written = self._run({self.ROOT_DOC: ROOT_WITH_RULE, self.RULE: grown}, written, "--write-baseline")
        self.assertEqual(0, code, out + err)                                  # 显式重写可以放宽，但要打印增长留痕
        self.assertEqual({}, written["violations"])                           # 体量只进上限，不登记成存量违规
        self.assertIn("[增长] size_budget\t%s\t基线 %d → 现 %d" % (self.RULE, size, len(grown.encode("utf-8"))), out)
        self.assertEqual(len(grown.encode("utf-8")), written["max_bytes"][self.RULE])
        code, out, err, _ = self._run({self.ROOT_DOC: ROOT_WITH_RULE, self.RULE: grown}, written)   # 重写后的基线读得回来
        self.assertEqual(0, code, out + err)
        code, out, err, written = self._run({self.ROOT_DOC: ROOT_WITH_RULE, self.RULE: "# r\n"}, written, "--update-baseline")
        self.assertEqual(0, code, out + err)
        self.assertEqual(len("# r\n".encode("utf-8")), written["max_bytes"][self.RULE])          # 变短后上限跟着收紧

    def test_update_refuses_a_newly_over_budget_file_even_when_size_is_not_selected(self):
        rule = "# r\n\n" + "规则" * 30
        with mock.patch.object(cad, "RULE_BUDGET", 100):
            code, out, err, _ = self._run({self.ROOT_DOC: ROOT_WITH_RULE, self.RULE: rule}, {"violations": {}}, "--only", "volatile", "--update-baseline")
        self.assertEqual(2, code)
        self.assertIn("size_budget\t%s\t基线 100 → 现" % self.RULE, err)      # 没选 size 组也拦得住：新文件超目标预算不许登记
        self.assertEqual({"violations": {}}, json.loads((self.tmp / "baseline.json").read_text(encoding="utf-8")))

    def test_write_baseline_records_the_present_state_and_announces_growth(self):
        code, out, err, written = self._run({self.ROOT_DOC: "# 根\n\n见 v509 起。\n"}, None, "--write-baseline")
        self.assertEqual(0, code, out + err)
        self.assertEqual({"volatile_fact": {self.ROOT_DOC: 1}}, written["violations"])
        code, out, err, written = self._run({self.ROOT_DOC: "# 根\n\n见 v509 与 v516。\n"}, written, "--write-baseline")
        self.assertEqual(0, code, out + err)
        self.assertIn("[增长] volatile_fact\tAGENTS.md\t基线 1 → 现 2", out)
        self.assertEqual({self.ROOT_DOC: 2}, written["violations"]["volatile_fact"])

    def test_strict_checks_have_no_exemptions_and_over_goal_files_are_named(self):
        for base in ({"violations": {"link_target_missing": {self.ROOT_DOC: 1}}}, {"violations": {"size_budget": {self.RULE: 1}}},
                     {"violations": {"bare_test_entry": {self.ROOT_DOC: 1}}},
                     {"max_bytes": {self.ROOT_DOC: 0}}, {"violations": {"no_such_check": {self.ROOT_DOC: 1}}},
                     {"violations": {"volatile_fact": {self.ROOT_DOC: 0}}}, {"violations": {"volatile_fact": {self.ROOT_DOC: True}}}, []):
            code, out, err, _ = self._run({self.ROOT_DOC: "# 根\n"}, base)
            self.assertEqual(2, code, "应被判为不可用的基线：%s%s%s" % (base, out, err))
            self.assertIn("基线不可用", err)
        code, out, err, written = self._run({self.ROOT_DOC: "# 根\n\n[断](nope.md)\n"}, None, "--write-baseline")
        self.assertEqual(2, code, out + err)
        self.assertIn("不得豁免 link_target_missing", err)
        self.assertIsNone(written)                                            # 拒绝时没有落盘
        # 超过目标预算的既有文件：上限钉住现长后不算违规，但每次运行都要点名
        with mock.patch.object(cad, "ROOT_BUDGET", 8):
            code, out, err, written = self._run({self.ROOT_DOC: "# 根\n\n很长\n"}, None, "--write-baseline")
            self.assertEqual(0, code, out + err)
            self.assertEqual(len("# 根\n\n很长\n".encode("utf-8")), written["max_bytes"][self.ROOT_DOC])
            code, out, err, _ = self._run({self.ROOT_DOC: "# 根\n\n很长\n"}, written)
        self.assertEqual(0, code, out + err)
        self.assertIn("[超预算] AGENTS.md\t现长", out)


class SizeBudgetTests(_FixtureMixin, unittest.TestCase):
    def test_root_over_budget_is_reported_and_within_budget_is_not(self):
        with mock.patch.object(cad, "ROOT_BUDGET", 10):
            self.write({"AGENTS.md": "0123456789"})
            self.assertEqual([], _checks(cad.check_size_budgets(str(self.tmp)), "size_budget"))
            self.write({"AGENTS.md": "0123456789A"})
            found = _checks(cad.check_size_budgets(str(self.tmp)), "size_budget")
        self.assertEqual(1, len(found))
        self.assertEqual("AGENTS.md", found[0]["file"])

    def test_skill_description_budget(self):
        files = {".zcode/skills/s/SKILL.md": "---\nname: s\ndescription: >-\n  " + "长" * 30 + "\n---\n\n# s\n"}
        self.write(files)
        with mock.patch.object(cad, "SKILL_DESC_BUDGET", 29):
            found = _checks(cad.check_size_budgets(str(self.tmp)), "skill_description_budget")
        self.assertEqual(1, len(found), found)


class VolatileFactTests(_FixtureMixin, unittest.TestCase):
    DOC = ".zcode/rules/r.md"

    def _scan(self, body):
        self.write({self.DOC: "# r\n\n" + body + "\n"})
        return [v["message"].split("：", 1)[0] for v in _checks(cad.check_volatile_facts(str(self.tmp)), "volatile_fact")]

    def test_each_marker_is_reported(self):
        self.assertEqual(["vtag"], self._scan("自 v509 起走新路径。"))
        self.assertEqual(["issue_or_pr"], self._scan("修复 issue #248 的坍缩。"))
        self.assertEqual(["issue_or_pr"], self._scan("PR #157 合入。"))
        self.assertEqual(["commit_hash"], self._scan("回滚到 1a2b3c4。"))
        self.assertEqual([], self._scan("### 4. 提交并创建 PR\n1. 核实目标平台"))
        self.assertEqual([], self._scan("case \"$START\" in (''|*[!0123456789abcdef]*) echo 没替换"))
        self.assertEqual(["date"], self._scan("2026-11-07 实证过。"))
        self.assertEqual(["struct_count"], self._scan("共 73 个模块。"))
        self.assertEqual(["struct_count"], self._scan("每升一代红 3 例。"))

    def test_stable_facts_and_urls_are_not_reported(self):
        for body in ("Python 3.8+ 与 `enc:v2` 信封。", "例如 v2 与 HTTP/2。", "见 https://example.invalid/issue/248 与 v2。",
                     "颜色 #1a2b3c4 与单词 deadbeef 都不是哈希。", "用例例如上文。", "预算 2048 MB、间隔 2 秒。"):
            self.assertEqual([], self._scan(body), body)

    def test_line_number_points_at_the_fact(self):
        self.write({self.DOC: "# r\n\n第一行。\n第二行 v509。\n"})
        found = _checks(cad.check_volatile_facts(str(self.tmp)), "volatile_fact")
        self.assertEqual(1, len(found))
        self.assertEqual(4, found[0]["line"])


class LinkTests(_FixtureMixin, unittest.TestCase):
    DOC = ".zcode/rules/r.md"

    def _links(self, extra):
        files = {self.DOC: "# r\n\n" + extra + "\n", "specs/a.md": "# 标题 一\n\n正文\n\n## 二\n"}
        self.write(files)
        return [v["check"] for v in cad.check_links(str(self.tmp))]

    def test_existing_file_and_anchor_pass(self):
        self.assertEqual([], self._links("[a](../../specs/a.md) 与 [b](../../specs/a.md#标题-一) 与 [c](#r)。"))

    def test_missing_file_and_anchor_are_reported(self):
        self.assertEqual(["link_target_missing"], self._links("[a](../../specs/nope.md)"))
        self.assertEqual(["link_anchor_missing"], self._links("[a](../../specs/a.md#不存在)"))

    def test_external_links_are_skipped(self):
        self.assertEqual([], self._links("[a](https://example.invalid/x#y)"))


class PathTokenTests(_FixtureMixin, unittest.TestCase):
    DOC = ".zcode/rules/r.md"

    def _paths(self, body, extra=None):
        files = {self.DOC: "# r\n\n" + body + "\n", "specs/a.md": "# a\n", "src/overlay/05-x.js": "",
                 "tests/t.py": ""}
        files.update(extra or {})
        self.write(files)
        return [v["check"] for v in cad.check_path_tokens(str(self.tmp))]

    def test_existing_paths_globs_and_test_refs_pass(self):
        body = "`specs/a.md` `src/overlay/05-*.js` `tests/t.py::Case::test_x` `../../specs/a.md` `zusage.py`"
        self.assertEqual([], self._paths(body), body)

    def test_missing_path_and_empty_glob_are_reported(self):
        self.assertEqual(["path_token_missing"], self._paths("看 `specs/nope.md`。"))
        self.assertEqual(["path_glob_empty"], self._paths("看 `src/none-*.js`。"))

    def test_non_repo_tokens_are_skipped(self):
        for tok in ("`example.invalid/x`", "`zcode.z.ai/remote`", "`.zcode/cli/db/db.sqlite`",
                    "`.zcode/plans/plan-*.md`", "`<home>/.zcode/v2`", "`--dev`", "`zusage.py`"):
            self.assertEqual([], self._paths("看 " + tok + "。"), tok)

    def test_git_runtime_dir_and_ignored_state_files_are_not_repo_paths(self):
        body = "`.git/worktrees` 与 `.zcode/state.json`"
        extra = {".git/HEAD": "ref: refs/heads/main\n", ".gitignore": ".zcode/state.json\n"}
        with mock.patch.object(cad, "is_ignored", side_effect=lambda root, path: path == ".zcode/state.json"):
            self.assertEqual([], self._paths(body, extra))
            self.assertEqual(["path_token_missing"], self._paths("`.git/worktrees` 与 `.zcode/other.json`", extra))
        with mock.patch.object(cad, "is_ignored", return_value=False):
            # 没有 .git 时首段在仓库里不存在，整条按外部路径跳过；有 .git 而没被忽略的状态文件仍要报
            self.assertEqual(["path_token_missing"], self._paths("`.zcode/state.json`", extra))
            self.assertEqual([], self._paths("`.git/worktrees`"))

    def test_windows_path_form_still_reaches_ignored_and_glob_checks(self):
        """Windows 形态等价验证（mac 可跑的形状级）：runner 上 `os.path.normpath` 产出反斜杠、`os.sep='\\'`，
        norm 归一必须把仓库相对路径换回 `/` 再交给 is_ignored 与 fnmatch，否则被忽略的状态文件误报缺失、
        通配路径全部匹配为空。这里在 POSIX 进程里替换 normpath/sep 模拟 Windows 的字符串形态（文件系统
        判断仍走 POSIX，missing/命中方向与 Windows 一致）；全语义验证在 CI windows runner。"""
        extra = {".git/HEAD": "ref: refs/heads/main\n", ".gitignore": ".zcode/state.json\n"}
        with mock.patch.object(cad, "is_ignored", side_effect=lambda root, path: path == ".zcode/state.json"), \
                mock.patch.object(cad.os.path, "normpath", ntpath.normpath), \
                mock.patch.object(cad.os, "sep", "\\"):
            self.assertEqual([], self._paths("`.git/worktrees` 与 `.zcode/state.json`", extra))
            self.assertEqual(["path_token_missing"], self._paths("`.git/worktrees` 与 `.zcode/other.json`", extra))
            self.assertEqual([], self._paths("`src/overlay/05-*.js` 与 `tests/t.py::Case::test_x`"))


class ReachabilityTests(_FixtureMixin, unittest.TestCase):
    def test_unreachable_rule_is_reported_and_transitive_reach_passes(self):
        files = {"AGENTS.md": "# 根\n\n先读 `.zcode/rules/a.md`。\n", ".zcode/rules/a.md": "# a\n\n再读 `.zcode/rules/b.md`。\n",
                 ".zcode/rules/b.md": "# b\n", ".zcode/rules/c.md": "# c\n"}
        self.write(files)
        found = cad.check_reachability(str(self.tmp))
        self.assertEqual(["rule_unreachable"], [v["check"] for v in found])
        self.assertEqual(".zcode/rules/c.md", found[0]["file"])
        files["AGENTS.md"] += "以及 [c](.zcode/rules/c.md)。\n"
        self.write(files)
        self.assertEqual([], cad.check_reachability(str(self.tmp)))

    def test_unreferenced_skill_file_is_reported(self):
        files = {".zcode/skills/s/SKILL.md": "# s\n", ".zcode/skills/s/references/x.md": "# x\n"}
        self.write(files)
        self.assertEqual(["skill_file_unreferenced"], [v["check"] for v in cad.check_reachability(str(self.tmp))])
        files[".zcode/skills/s/SKILL.md"] = "# s\n\n见 references/x.md。\n"
        self.write(files)
        self.assertEqual([], [v for v in cad.check_reachability(str(self.tmp)) if v["check"] == "skill_file_unreferenced"])


class DuplicateTests(_FixtureMixin, unittest.TestCase):
    SENT = "修改桌面浮层额度客户端模型拉取或资源采样代码时必须优先修改分片源码再运行同步脚本生成根产物文件"

    def test_same_sentence_in_two_files_is_reported_once(self):
        self.write({"AGENTS.md": "# 根\n\n" + self.SENT + "。\n", ".zcode/rules/r.md": "# r\n\n" + self.SENT + "。\n"})
        found = _checks(cad.check_duplicates(str(self.tmp)), "duplicate_sentence")
        self.assertEqual(1, len(found), found)

    def test_different_sentences_pass(self):
        self.write({"AGENTS.md": "# 根\n\n" + self.SENT + "。\n", ".zcode/rules/r.md": "# r\n\n" + self.SENT[::-1] + "。\n"})
        self.assertEqual([], cad.check_duplicates(str(self.tmp)))

    def test_long_common_block_is_reported_even_without_sentence_boundary(self):
        block = ("状态条以本窗口分栏为准匹配不到的新会话显示零值不借全局最近会话隔离键包括工作区身份同不代表同服务器数据"
                 "远端必须手工部署匹配的查询脚本通道必须免交互不能解密复用宿主密码私钥口令不自动部署或登录递归防护不可去除") * 2
        self.assertGreater(len(cad.normalize(block)), cad.DUP_ACROSS)
        self.write({"AGENTS.md": "# 根\n\n前缀" + block + "后缀甲\n", ".zcode/rules/r.md": "# r\n\n引言" + block + "后缀乙\n"})
        self.assertEqual(["duplicate_block"], [v["check"] for v in cad.check_duplicates(str(self.tmp))])

    def test_common_block_below_threshold_passes_and_misaligned_sampling_still_catches_long_blocks(self):
        short = "两个文件共用的一小段话不到阈值" * 3
        self.assertGreater(len(cad.normalize(short)), cad.SHINGLE + cad.STRIDE)
        self.assertLess(len(cad.normalize(short)), cad.DUP_ACROSS)
        self.write({"AGENTS.md": "# 根\n\n" + short + "。\n", ".zcode/rules/r.md": "# r\n\n" + short + "。\n"})
        self.assertEqual([], [v for v in cad.check_duplicates(str(self.tmp)) if v["check"] == "duplicate_block"])
        # 抽样步长错位 1..7 的长公共片段同样要抓到（粗筛只对较大一侧抽样）
        for offset in range(1, cad.STRIDE):
            pad = "甲乙丙丁戊己庚辛壬癸" * 3
            self.write({"AGENTS.md": "# 根\n\n" + pad[:offset] + block_long() + "。\n",
                        ".zcode/rules/r.md": "# r\n\n" + pad[:offset + 1] + block_long() + "。\n"})
            self.assertEqual(["duplicate_block"], [v["check"] for v in cad.check_duplicates(str(self.tmp))], offset)


def block_long():
    block = "各目标分别维护今日错误缓存与恢复失败不借本地或其它目标总量保留同身份最近成功快照并标记过期空值与错误不等于成功" * 3
    assert len(block) > 120
    return block


class SkillFrontmatterTests(_FixtureMixin, unittest.TestCase):
    SKILL = ".zcode/skills/s/SKILL.md"

    def _fm(self, body):
        self.write({self.SKILL: body})
        return [v["message"] for v in cad.check_skill_frontmatter(str(self.tmp))]

    def test_valid_frontmatter_passes(self):
        self.assertEqual([], self._fm("---\nname: s\ndescription: 做事。\n---\n\n# s\n"))

    def test_missing_mismatched_and_empty_are_reported(self):
        self.assertEqual(1, len(self._fm("# 没有-frontmatter\n")))
        self.assertEqual(1, len(self._fm("---\nname: other\ndescription: 做事。\n---\n\n# s\n")))
        self.assertEqual(1, len(self._fm("---\nname: s\ndescription:\n---\n\n# s\n")))

    def test_block_description_is_recognized(self):
        self.assertEqual("", cad.skill_description("x", "---\nname: s\ndescription: >-\n  第一行\n  第二行\n---\n")[:0])
        self.assertTrue(cad.skill_description("x", "---\nname: s\ndescription: >-\n  第一行\n  第二行\n---\n"))


class TestEntryTests(_FixtureMixin, unittest.TestCase):
    """一键检查命令不得以裸命令（不点名模式）出现在指令层与子代理定义里：无参等于完整检查，写成要跑的命令
    就是「改一点就全量」的旧默认。同一行点名了模式的说明性引用放行。"""
    ROOT_DOC = "AGENTS.md"
    SKILL = ".zcode/skills/s/SKILL.md"
    AGENT = ".zcode/agents/review-runner.md"

    def _scan(self, files):
        self.write(files)
        return [(v["file"], v["line"]) for v in _checks(cad.check_test_entry(str(self.tmp)), "bare_test_entry")]

    def test_bare_command_is_reported_in_every_instruction_kind_with_its_line(self):
        self.assertEqual([(self.ROOT_DOC, 3), (self.SKILL, 1), (self.AGENT, 1)], self._scan({
            self.ROOT_DOC: "# 根\n\n- 改完跑 `python3 -B scripts/check_all.py`。\n",
            self.SKILL: "收口前运行 scripts/check_all.py 全套。\n",
            self.AGENT: "- 跑 `scripts/check_all.py` 时看退出码。\n",
            "docs/rules/tests.md": "# 测试\n\n旧默认已撤。\n"}))

    def test_a_line_that_names_a_mode_passes(self):
        for body in ("改完跑 `python3 -B scripts/check_all.py --dev`。", "收口用 `--gate`：一键检查统一从 `scripts/check_all.py` 出。",
                     "夜间 CI 跑 check_all.py --full --fresh。", "先 `check_all.py --plan --phase dev` 看它选什么。",
                     "`check_all.py --quick` 只做预检。", "跑 `scripts/check_all.py`（`--dev`、`--gate` 或旧模式）时看退出码。"):
            self.assertEqual([], self._scan({self.ROOT_DOC: "# 根\n\n" + body + "\n"}), body)

    def test_mentions_without_the_command_are_not_reported(self):
        for body in ("约定由 check_all 预检机械执行。", "改 `scripts/check_conventions.py`。", "`scripts/release_tool.py` 负责发版。"):
            self.assertEqual([], self._scan({self.ROOT_DOC: "# 根\n\n" + body + "\n"}), body)

    def test_the_repository_names_a_mode_on_every_mention(self):
        self.assertEqual([], _checks(cad.run_all(str(ROOT)), "bare_test_entry"))


if __name__ == "__main__":
    unittest.main()
