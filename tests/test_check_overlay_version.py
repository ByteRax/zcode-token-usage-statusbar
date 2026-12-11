# -*- coding: utf-8 -*-
"""scripts/check_overlay_version.py 的回归：临时 git 仓库里逐条验四种结局（违规、通过、跳过、错误），
外加「什么算代码改动」的正反样本（注释、台账、纯改名不算；字符串里的 // 算）。

检查被改坏时这里变红：分片改了却不报、把未提交的中间迭代也算进去、把字符串当成注释、把纯改名当成代码改动。
"""
import contextlib
import io
import os
import shutil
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

cov = load_module("check_overlay_version_under_test", ROOT / "scripts" / "check_overlay_version.py")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0
HOME = "src/overlay/06-instance-dom-and-styles.js"
SHARD = "src/overlay/05-a.js"
HOME_BASE = (
    "/* VERSION 台账（多行）：\n"
    " * → v9 旧条目\n"
    " * → v10 新条目\n"
    " */\n"
    "    var VERSION = \"v10\";\n"
    "    function boot() { return 1; }\n")
SHARD_BASE = "    function a() { return \"https://example.invalid//not-a-comment\"; }\n"


def _git(repo, *args):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", LC_ALL="C",
               GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
    proc = subprocess.run(
        ["git", "-C", str(repo), "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"] + list(args),
        stdin=subprocess.DEVNULL, capture_output=True, env=env, creationflags=NO_WINDOW)
    if proc.returncode != 0:
        raise RuntimeError("git %s failed: %s" % (" ".join(args), proc.stderr.decode("utf-8", "replace")))
    return proc.stdout.decode("utf-8", "replace").strip()


def _bumped(version="v11"):
    return HOME_BASE.replace(" * → v10 新条目\n", " * → v10 新条目\n * → %s 本次\n" % version).replace('"v10"', '"%s"' % version)


class CommentStripTests(unittest.TestCase):
    def test_line_and_block_comments_go_and_strings_stay(self):
        src = "var a = 1; // 尾注\n/* 块注\n * 仍在其内 */ var b = 'x//y'; var c = \"p/*q*/r\";\n"
        # 行注释、块注释各换成一个空格；'x//y' 与 "p/*q*/r" 原样保留
        self.assertEqual(cov.strip_js_comments(src), "var a = 1;  \n  var b = 'x//y'; var c = \"p/*q*/r\";\n")

    def test_template_literal_keeps_comment_markers_inside(self):
        src = "var t = `<a href=\"u//v\">x</a>`; // 注\n"
        self.assertEqual(cov.strip_js_comments(src), "var t = `<a href=\"u//v\">x</a>`;  \n")

    def test_escaped_quote_does_not_end_the_string(self):
        src = "var s = 'it\\'s // fine'; // 注\n"
        self.assertEqual(cov.normalize(src), "var s = 'it\\'s // fine';")

    def test_normalize_folds_whitespace_and_keeps_none(self):
        self.assertEqual(cov.normalize("  a\n\tb  /* x */ c\n"), "a b c")
        self.assertIsNone(cov.normalize(None))


class RepoCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="overlay-version-"))
        self.addCleanup(shutil.rmtree, str(self.tmp), True)
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        _git(self.repo, "init", "--quiet")
        _git(self.repo, "config", "core.autocrlf", "false")
        self.write({"README.md": "# readme\n", "overlay.js": "// built\n", HOME: HOME_BASE, SHARD: SHARD_BASE})
        self.base = self.commit("base")
        _git(self.repo, "update-ref", "refs/remotes/fork/main", self.base)
        _git(self.repo, "checkout", "--quiet", "-b", "work")

    def write(self, files):
        for rel, text in files.items():
            path = self.repo / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(text.encode("utf-8"))

    def commit(self, message="change"):
        _git(self.repo, "add", "-A")
        _git(self.repo, "commit", "--quiet", "-m", message)
        return _git(self.repo, "rev-parse", "HEAD")

    def run_check(self, *args):
        out = io.StringIO()
        with mock.patch.object(cov, "ROOT", self.repo), contextlib.redirect_stdout(out):
            code = cov.main(list(args))
        return code, out.getvalue()

    def test_committed_shard_change_without_bump_is_a_violation(self):
        self.write({SHARD: "    function a() { return 2; }\n"})
        self.commit()
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("[违规]", out)
        self.assertIn("VERSION 仍是 v10", out)
        self.assertIn(SHARD, out)
        self.assertIn("sync_plugin.py", out)

    def test_committed_shard_change_with_bump_passes(self):
        self.write({SHARD: "    function a() { return 2; }\n", HOME: _bumped()})
        self.commit()
        code, out = self.run_check()
        self.assertEqual(code, 0)
        self.assertRegex(out, r"\[通过\] 分片代码改动 2 个，VERSION v10 → v11")

    def test_comment_and_ledger_only_change_needs_no_bump(self):
        self.write({SHARD: SHARD_BASE + "    // 只是注释\n/* 也只是\n   注释 */\n",
                    HOME: HOME_BASE.replace(" * → v10 新条目\n", " * → v10 新条目改了说明\n")})
        self.commit()
        code, out = self.run_check()
        self.assertEqual(code, 0)
        self.assertRegex(out, r"\[通过\] 没有已提交的分片改动")

    def test_uncommitted_work_is_not_judged(self):
        self.write({SHARD: "    function a() { return 3; }\n"})
        code, out = self.run_check()
        self.assertEqual(code, 0)
        self.assertRegex(out, r"\[通过\] 没有已提交的分片改动")

    def test_change_inside_a_string_literal_is_code(self):
        self.write({SHARD: SHARD_BASE.replace("not-a-comment", "changed"), HOME: HOME_BASE})
        self.commit()
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn(SHARD, out)

    def test_new_and_deleted_shards_count_as_code(self):
        self.write({"src/overlay/07-new.js": "    function n() {}\n"})
        self.commit()
        self.assertEqual(self.run_check()[0], 1)
        _git(self.repo, "rm", "--quiet", "-f", SHARD)
        _git(self.repo, "commit", "--quiet", "-m", "delete")
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn(SHARD, out)

    def test_pure_rename_is_not_a_code_change(self):
        _git(self.repo, "mv", SHARD, "src/overlay/05-b.js")
        _git(self.repo, "commit", "--quiet", "-m", "rename")
        code, out = self.run_check()
        self.assertEqual(code, 0, out)

    def test_sub_branch_of_an_unmerged_bumped_branch_carries_the_bump(self):
        # 功能分支自己升过号（v10 → v11）但还没合并；从它上面再开的子分支以主干为基线时带着那次升号通过
        _git(self.repo, "checkout", "--quiet", "-b", "feature")
        self.write({SHARD: "    function a() { return 11; }\n", HOME: _bumped()})
        self.commit("feature bump")
        _git(self.repo, "checkout", "--quiet", "-b", "sub")
        self.write({SHARD: "    function a() { return 12; }\n"})
        self.commit("sub change")
        code, out = self.run_check()
        self.assertEqual(code, 0, out)
        self.assertRegex(out, r"\[通过\] 分片代码改动 2 个，VERSION v10 → v11")
        # 换成以功能分支为基线，子分支自己没有号
        code, out = self.run_check("--base", "refs/heads/feature")
        self.assertEqual(code, 1, out)
        self.assertIn("VERSION 仍是 v11", out)

    def test_versions_are_compared_at_the_fork_point_not_at_the_base_tip(self):
        # 基线在分叉之后自己往前走了（别的分支升到 v11）；本分支相对分叉点升过号就通过。
        # 与基线末端撞号是另一件事（合并冲突与版本锁用例管），不在这里判
        _git(self.repo, "checkout", "--quiet", "-b", "other", self.base)
        self.write({SHARD: "    function a() { return 20; }\n", HOME: _bumped()})
        self.commit("other bump")
        _git(self.repo, "update-ref", "refs/remotes/fork/main", _git(self.repo, "rev-parse", "HEAD"))
        _git(self.repo, "checkout", "--quiet", "work")
        self.write({SHARD: "    function a() { return 21; }\n", HOME: _bumped()})
        self.commit("own bump")
        code, out = self.run_check()
        self.assertEqual(code, 0, out)
        self.assertRegex(out, r"VERSION v10 → v11")

    def _land_a_bumped_pr_on_main_then_rebase_work_onto_it(self, subject="Merge pull request #50 from owner/feat-x"):
        """主线合入一个升到 v11 的 PR（GitHub 合并提交），再把 work 分支挪到它之上；fork/main 仍停在 base。"""
        _git(self.repo, "checkout", "--quiet", "-b", "landed", self.base)
        self.write({HOME: _bumped()})
        self.commit(subject)
        landed = _git(self.repo, "rev-parse", "HEAD")
        _git(self.repo, "checkout", "--quiet", "-B", "work", landed)
        return landed

    def test_pr_merge_subject_without_a_from_clause_is_still_an_anchor(self):
        # 头分支合并后被删，GitHub 的合并提交主题只剩「Merge pull request #890」——本仓主线第一父链上
        # 约七分之一的合并提交是这种形态。识别条件不能依赖「from …」，否则守卫在这种合并点上静默失效。
        self._land_a_bumped_pr_on_main_then_rebase_work_onto_it("Merge pull request #890")
        self.write({SHARD: "    function a() { return 2; }\n"})
        self.commit("own change without bump")
        code, out = self.run_check()
        self.assertEqual(code, 1, out)
        self.assertIn("没离开主线合并点", out)
        self.assertIn("VERSION 仍是 v11", out)

    def test_explicit_stale_base_is_told_to_change_the_base_not_to_fetch(self):
        # 显式 --base 多是提交号，fetch 不会让它移动：提示不能让人去 fetch
        self._land_a_bumped_pr_on_main_then_rebase_work_onto_it()
        self.write({SHARD: "    function a() { return 2; }\n"})
        self.commit("own change without bump")
        code, out = self.run_check("--base", self.base)
        self.assertEqual(code, 1, out)
        self.assertIn("--base 换成真正的合并目标提交", out)
        self.assertNotIn("git fetch", out)
        # 缺省基线是远端跟踪引用：刷新它要 fetch
        code, out = self.run_check()
        self.assertEqual(code, 1, out)
        self.assertIn("先 git fetch 刷新基线再查", out)

    def test_stale_remote_tracking_base_does_not_lend_main_s_own_bump_to_the_branch(self):
        # 本地 refs/remotes/fork/main 没 fetch、停在 v10；真正的合并目标已经是 v11。分支 rebase 到它之上、
        # 改了分片代码却没升号：VERSION(v11) > 基线(v10) 只是主线自己的升号，不能算成本分支的。
        self._land_a_bumped_pr_on_main_then_rebase_work_onto_it()
        self.write({SHARD: "    function a() { return 2; }\n"})
        self.commit("own change without bump")
        code, out = self.run_check()
        self.assertEqual(code, 1, out)
        self.assertIn("[违规]", out)
        self.assertIn("VERSION 仍是 v11", out)
        self.assertIn("主线合并点", out)
        self.assertIn("fork/main 停在", out)
        self.assertIn(SHARD, out)

    def test_branch_rebased_onto_new_main_with_its_own_bump_still_passes(self):
        landed = self._land_a_bumped_pr_on_main_then_rebase_work_onto_it()
        self.write({SHARD: "    function a() { return 2; }\n", HOME: _bumped("v12")})
        self.commit("own change with bump")
        code, out = self.run_check()
        self.assertEqual(code, 0, out)
        self.assertRegex(out, r"\[通过\] 分片代码改动 2 个，VERSION v10 → v12")
        # 基线刷新到真正的合并目标之后，走原来的口径，同样通过
        _git(self.repo, "update-ref", "refs/remotes/fork/main", landed)
        code, out = self.run_check()
        self.assertEqual(code, 0, out)
        self.assertRegex(out, r"\[通过\] 分片代码改动 2 个，VERSION v11 → v12")

    def test_rebased_branch_with_no_code_change_of_its_own_is_not_flagged(self):
        # 挪到新主线之上后只改了注释：没有自己的代码改动，不算违规
        self._land_a_bumped_pr_on_main_then_rebase_work_onto_it()
        self.write({SHARD: SHARD_BASE + "    // 只是注释\n"})
        self.commit("comment only")
        code, out = self.run_check()
        self.assertEqual(code, 0, out)
        self.assertRegex(out, r"\[通过\].*VERSION v10 → v11")

    def test_merging_main_into_the_branch_is_not_a_main_line_anchor(self):
        # 把新主线并进分支（合并提交在分支这一侧）：不算「分支基于主线合并点」，仍按原口径
        landed = self._land_a_bumped_pr_on_main_then_rebase_work_onto_it()
        _git(self.repo, "checkout", "--quiet", "-B", "side", self.base)
        self.write({SHARD: "    function a() { return 7; }\n"})
        self.commit("side change")
        _git(self.repo, "merge", "--quiet", "--no-ff", "-m", "Merge remote-tracking branch 'fork/main' into side", landed)
        self.write({SHARD: "    function a() { return 8; }\n"})
        self.commit("side change after merge")
        code, out = self.run_check()
        self.assertEqual(code, 0, out)
        self.assertNotIn("主线合并点", out)

    def test_head_being_the_pr_merge_commit_itself_is_not_an_anchor(self):
        # 本地 main 刚合入一个自己升了号的 PR、fork/main 还没刷新（gh pr merge 后的常态）：HEAD 带着合并主题，
        # 应当通过（v10 → v12）。注意这条夹具的 HEAD 是单亲提交——它钉的是「不误伤」，钉不住「排除 HEAD」；
        # 后者由 test_a_pr_merge_commit_on_main_that_forgot_to_bump_is_still_caught 用真的合并提交来钉。
        _git(self.repo, "checkout", "--quiet", "-B", "mainline", self.base)
        self.write({SHARD: "    function a() { return 30; }\n", HOME: _bumped("v12")})
        self.commit("Merge pull request #51 from owner/feat-y")
        code, out = self.run_check()
        self.assertEqual(code, 0, out)
        self.assertRegex(out, r"\[通过\] 分片代码改动 2 个，VERSION v10 → v12")

    def test_a_pr_merge_commit_on_main_that_forgot_to_bump_is_still_caught(self):
        # 「排除 HEAD」真正起作用的场景：HEAD 自己是一处真的 PR 合并提交（两个父），它并入的分片改动没升号，
        # 下方还有更早的主线合并点。不排除 HEAD 时锚点就是它自己、「其后的改动」恒为空，这次漏升号就看不见。
        # （上一条用例的 HEAD 是带合并主题的单亲提交，去掉排除后结局不变，钉不住这个条件。）
        landed = self._land_a_bumped_pr_on_main_then_rebase_work_onto_it()   # 主线合并点：v11
        _git(self.repo, "checkout", "--quiet", "-b", "feat-y", landed)
        self.write({SHARD: "    function a() { return 31; }\n"})
        self.commit("feat-y change without bump")
        _git(self.repo, "checkout", "--quiet", "landed")
        _git(self.repo, "merge", "--quiet", "--no-ff", "-m", "Merge pull request #51 from owner/feat-y", "feat-y")
        self.assertEqual(len(_git(self.repo, "rev-parse", "HEAD^@").split()), 2, "HEAD 是真的合并提交")
        code, out = self.run_check()
        self.assertEqual(code, 1, out)
        self.assertIn("没离开主线合并点", out)
        self.assertIn("VERSION 仍是 v11", out)

    def test_version_lower_than_base_is_a_violation(self):
        self.write({SHARD: "    function a() { return 2; }\n", HOME: HOME_BASE.replace('"v10"', '"v9.1"')})
        self.commit()
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("v9.1", out)

    def test_missing_version_declaration_at_head_is_reported(self):
        self.write({HOME: HOME_BASE.replace("    var VERSION = \"v10\";\n", "")})
        self.commit()
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("找不到 VERSION 声明", out)

    def test_missing_default_base_skips_instead_of_failing(self):
        _git(self.repo, "update-ref", "-d", "refs/remotes/fork/main")
        self.write({SHARD: "    function a() { return 2; }\n"})
        self.commit()
        code, out = self.run_check()
        self.assertEqual(code, 0)
        self.assertRegex(out, r"^check_overlay_version: \[跳过\] 取不到基线")
        self.assertIn("base_ref_missing", out)

    def test_explicit_base_ref_is_used_and_a_bad_one_is_an_error(self):
        _git(self.repo, "branch", "dev", self.base)
        _git(self.repo, "update-ref", "-d", "refs/remotes/fork/main")
        self.write({SHARD: "    function a() { return 2; }\n"})
        self.commit()
        code, _ = self.run_check("--base", "refs/heads/dev")
        self.assertEqual(code, 1)
        code, out = self.run_check("--base", "refs/heads/nope")
        self.assertEqual(code, 2)
        self.assertIn("[错误]", out)
        code, out = self.run_check("--base=--output=/x")
        self.assertEqual(code, 2)
        self.assertIn("invalid_base_ref", out)

    def test_repository_itself_runs_and_reports_an_outcome(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = cov.main([])
        lines = out.getvalue().splitlines()
        self.assertTrue(lines, "没有任何输出")
        self.assertIn(code, (0, 1, 2), lines[0])
        self.assertRegex(lines[0], r"^check_overlay_version: \[(通过|跳过|违规|错误)\] ")
        if code == 1:
            self.assertIn("src/overlay/", lines[0])


if __name__ == "__main__":
    unittest.main()
