# -*- coding: utf-8 -*-
"""scripts/check_ui_consistency.py 的静态棘轮反绕过回归（specs/ui-design-system.md §7、§8）。

覆盖：基线生成与通过、新违规定位、跨文件抵消、路径重命名迁移不带来额度、移端不豁免、
注释不计数、var 回退豁免、ZU_TOKENS 区间豁免、extension 的 root-selector 豁免、
--update-baseline 只许收敛、非法 exceptions、规则版本不匹配、输出稳定、z-index 变体、
无基线用法错误。以子进程黑盒驱动 CLI，夹具全部落在 tempfile 临时目录，不触真实仓库状态。

单文件可独立运行：python3 -B -m unittest tests/test_ui_consistency.py
"""
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts" / "check_ui_consistency.py"


def fp_of(rule, text):
    """与检查器同款的指纹公式（sha1(规则名 + "|" + 归一化命中文本)，不含路径）。"""
    return hashlib.sha1((rule + "|" + text).encode("utf-8")).hexdigest()


def run_tool(*argv):
    proc = subprocess.run([sys.executable, "-B", str(SCRIPT)] + list(argv),
                          capture_output=True, encoding="utf-8", errors="replace")
    return proc.returncode, proc.stdout, proc.stderr


BASE_TREE = {
    "src/overlay/10-alpha.js": 'var css = ".a{color:#fff;color:#fff}";\n',
    "src/overlay/11-beta.js": 'var css = ".b{font-size:12px;z-index:2147483647}";\n',
    "wb-overlay.cjs": 'var css = ".w{color:rgb(1, 2, 3)}";\n',
    "plugins/zcode-token-usage-statusbar/extension-view-context.js":
        '<!doctype html><style>:root{--x:1}</style><svg width="1"></svg>\n',
    "src/mobile/10-m.js": 'var el; el.style.zIndex = "9999";\n',
}

FP_FFF = fp_of("raw-color", "#fff")
BASE_SHA = "0123456789abcdef"


class UiConsistencyCheckerTests(unittest.TestCase):
    def make_tree(self, files):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        for rel, content in files.items():
            p = root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(content, encoding="utf-8")
        return root

    def baseline_path(self, root):
        return str(root / "bl.json")

    def write_baseline(self, root):
        code, out, err = run_tool("--write-baseline", "--from-root", str(root),
                                  "--base-sha", BASE_SHA, "--baseline", self.baseline_path(root))
        self.assertEqual(code, 0, out + err)
        bl = json.loads((root / "bl.json").read_text(encoding="utf-8"))
        self.assertEqual(bl["base_sha"], BASE_SHA)
        return bl

    def check(self, root, baseline=None):
        return run_tool("--check", "--root", str(root),
                        "--baseline", baseline or self.baseline_path(root))

    def report(self, root, *extra):
        code, out, err = run_tool("--json", "--no-time", "--root", str(root), *extra)
        self.assertEqual(code, 0, out + err)
        return json.loads(out)

    def update(self, root):
        return run_tool("--update-baseline", "--root", str(root),
                        "--baseline", self.baseline_path(root))

    def rewrite_baseline(self, root):
        return run_tool("--write-baseline", "--from-root", str(root),
                        "--base-sha", BASE_SHA, "--baseline", self.baseline_path(root))

    def test_write_baseline_then_check_passes(self):
        root = self.make_tree(BASE_TREE)
        bl = self.write_baseline(root)
        self.assertEqual(sorted(bl["files"].keys()), sorted(BASE_TREE.keys()))
        self.assertEqual(bl["files"]["src/overlay/10-alpha.js"]["raw-color"][FP_FFF], 2)
        code, out, err = self.check(root)
        self.assertEqual(code, 0, out + err)
        self.assertIn("通过", out)

    def test_new_color_literal_fails_with_location_and_rule(self):
        root = self.make_tree(BASE_TREE)
        self.write_baseline(root)
        p = root / "src/overlay/11-beta.js"
        p.write_text(p.read_text(encoding="utf-8") + 'var c = ".c{color:#abcdef}";\n',
                     encoding="utf-8")
        code, out, err = self.check(root)
        self.assertEqual(code, 1)
        self.assertIn("raw-color", out)
        self.assertIn("src/overlay/11-beta.js:2", out)
        self.assertIn(fp_of("raw-color", "#abcdef"), out)

    def test_cross_file_cancellation_is_rejected(self):
        root = self.make_tree(BASE_TREE)
        self.write_baseline(root)
        (root / "src/overlay/10-alpha.js").write_text('var css = ".a{color:#fff}";\n',
                                                      encoding="utf-8")
        (root / "wb-overlay.cjs").write_text(
            'var css = ".w{color:rgb(1, 2, 3)}";\nvar z = ".z{color:#abc}";\n', encoding="utf-8")
        code, out, err = self.check(root)
        self.assertEqual(code, 1)
        self.assertIn("wb-overlay.cjs", out)
        self.assertIn("raw-color", out)
        self.assertIn(fp_of("raw-color", "#abc"), out)
        self.assertIn("已收敛", out)  # A 文件的减少只记收敛，不抵消 B 的新增

    def test_rename_needs_manual_migration_and_grants_no_headroom(self):
        root = self.make_tree(BASE_TREE)
        self.write_baseline(root)
        (root / "src/overlay/11-beta.js").rename(root / "src/overlay/12-beta.js")
        code, out, err = self.check(root)
        self.assertEqual(code, 1)
        self.assertIn("疑似重命名", out)
        self.assertIn("src/overlay/12-beta.js", out)
        # 人工把基线 files 路径键迁移过去
        bl_path = root / "bl.json"
        bl = json.loads(bl_path.read_text(encoding="utf-8"))
        bl["files"]["src/overlay/12-beta.js"] = bl["files"].pop("src/overlay/11-beta.js")
        bl_path.write_text(json.dumps(bl, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
                           encoding="utf-8")
        code, out, err = self.check(root)
        self.assertEqual(code, 0, out + err)
        # 迁移不带来新额度：改名后的文件再加一处即失败
        p = root / "src/overlay/12-beta.js"
        p.write_text(p.read_text(encoding="utf-8") + 'var q = ".q{color:#123456}";\n',
                     encoding="utf-8")
        code, out, err = self.check(root)
        self.assertEqual(code, 1)

    def test_move_hit_across_surfaces_is_rejected(self):
        root = self.make_tree(BASE_TREE)
        self.write_baseline(root)
        (root / "src/overlay/10-alpha.js").write_text('var css = "";\n', encoding="utf-8")
        (root / "wb-overlay.cjs").write_text(
            'var css = ".w{color:rgb(1, 2, 3)}";\nvar m = ".m{color:#fff}";\n', encoding="utf-8")
        code, out, err = self.check(root)
        self.assertEqual(code, 1)
        self.assertIn("wb-overlay.cjs", out)
        self.assertIn(fp_of("raw-color", "#fff"), out)

    def test_comments_are_not_counted(self):
        files = {"src/overlay/13-cmt.js":
                 'var pre = 1;\n'
                 '// .c{color:#fff}\n'
                 '/*\n'
                 '.d{font-size:12px}\n'
                 '   * color:#010203\n'
                 '*/\n'
                 'var post = ".e{color:#000}";\n'}
        root = self.make_tree(files)
        rep = self.report(root)
        rules = rep["surfaces"]["desktop"]["files"]["src/overlay/13-cmt.js"]
        self.assertEqual(sorted(rules.keys()), ["raw-color"])
        self.assertEqual(rules["raw-color"]["count"], 1)
        self.assertEqual(rules["raw-color"]["hits"][0]["text"], "#000")
        self.write_baseline(root)
        code, out, err = self.check(root)
        self.assertEqual(code, 0, out + err)

    def test_var_fallback_colors_are_exempt(self):
        files = {"src/overlay/14-fb.js":
                 'var s = ".x{color:var(--color-x,#fff)}";\n'
                 'var t = ".y{border:var(--zu-ui-c-border,'
                 'var(--color-border,rgba(255,255,255,.14)))}";\n'}
        root = self.make_tree(files)
        rep = self.report(root)
        self.assertEqual(rep["surfaces"]["desktop"]["files"]["src/overlay/14-fb.js"], {})
        p = root / "src/overlay/14-fb.js"
        p.write_text(p.read_text(encoding="utf-8") + 'var u = ".z{color:#010203}";\n',
                     encoding="utf-8")
        rep = self.report(root)
        rules = rep["surfaces"]["desktop"]["files"]["src/overlay/14-fb.js"]
        self.assertEqual(rules["raw-color"]["count"], 1)
        self.assertEqual(rules["raw-color"]["hits"][0]["text"], "#010203")

    def test_zu_tokens_interval_exempt_but_same_text_outside_counts(self):
        files = {"src/overlay/00-ui-a-tokens-and-icons.js":
                 'var ZU_TOKENS = {\n'
                 '  color: {\n'
                 '    "c-bg": { host: "--color-background", fallback: "#161616" }\n'
                 '  }\n'
                 '};\n'
                 'var later = { fallback: "#161616" };\n'}
        root = self.make_tree(files)
        rep = self.report(root)
        rules = rep["surfaces"]["desktop"]["files"]["src/overlay/00-ui-a-tokens-and-icons.js"]
        self.assertEqual(rules["raw-color"]["count"], 1)
        self.assertEqual(rules["raw-color"]["hits"][0]["line"], 6)
        bl = self.write_baseline(root)
        self.assertEqual(bl["files"]["src/overlay/00-ui-a-tokens-and-icons.js"]
                         ["raw-color"][fp_of("raw-color", "#161616")], 1)

    def test_root_selector_exempt_on_extension_only(self):
        files = {
            "src/overlay/15-root.js": 'var s = ":root{--y:2}";\n',
            "plugins/zcode-token-usage-statusbar/extension-view-context.js":
                '<!doctype html><style>:root{--x:1}</style>\n',
        }
        root = self.make_tree(files)
        rep = self.report(root)
        self.assertEqual(
            rep["surfaces"]["desktop"]["files"]["src/overlay/15-root.js"]["root-selector"]["count"],
            1)
        self.assertEqual(
            rep["surfaces"]["extension"][
                "files"]["plugins/zcode-token-usage-statusbar/extension-view-context.js"],
            {})

    def test_update_baseline_only_converges(self):
        root = self.make_tree(BASE_TREE)
        self.write_baseline(root)
        bl_path = root / "bl.json"
        # 增长形态一：已有指纹计数上升 → 拒绝
        (root / "src/overlay/10-alpha.js").write_text(
            'var css = ".a{color:#fff;color:#fff;color:#fff}";\n', encoding="utf-8")
        code, out, err = self.update(root)
        self.assertEqual(code, 1)
        self.assertIn("只允许收敛", err)
        # 增长形态二：新指纹 → 拒绝
        (root / "src/overlay/10-alpha.js").write_text(
            'var css = ".a{color:#fff;color:#fff}";\nvar n = ".n{color:#fedcba}";\n',
            encoding="utf-8")
        code, out, err = self.update(root)
        self.assertEqual(code, 1)
        # 收敛：降到基线以下 → 接受，新基线计数同步下降，base_sha 保留
        (root / "src/overlay/10-alpha.js").write_text('var css = ".a{color:#fff}";\n',
                                                      encoding="utf-8")
        code, out, err = self.update(root)
        self.assertEqual(code, 0, out + err)
        bl = json.loads(bl_path.read_text(encoding="utf-8"))
        self.assertEqual(bl["files"]["src/overlay/10-alpha.js"]["raw-color"][FP_FFF], 1)
        self.assertEqual(bl["base_sha"], BASE_SHA)

    def test_illegal_exception_entries_are_usage_errors(self):
        root = self.make_tree(BASE_TREE)
        self.write_baseline(root)
        bl_path = root / "bl.json"
        for missing in ("reason", "owner"):
            bl = json.loads(bl_path.read_text(encoding="utf-8"))
            exc = {"path": "src/overlay/10-alpha.js", "rule": "raw-color",
                   "fingerprint": FP_FFF, "reason": "业务色", "owner": "ui"}
            exc.pop(missing)
            bl["exceptions"] = [exc]
            bl_path.write_text(json.dumps(bl, ensure_ascii=False, indent=2) + "\n",
                               encoding="utf-8")
            code, out, err = self.check(root)
            self.assertEqual(code, 2, out + err)
            self.assertIn(missing, err)

    def test_rules_version_mismatch_rejects_and_rewrite_restores(self):
        root = self.make_tree(BASE_TREE)
        self.write_baseline(root)
        bl_path = root / "bl.json"
        bl = json.loads(bl_path.read_text(encoding="utf-8"))
        bl["rules_version"] = bl["rules_version"] + 1   # 相对于当前规则版本制造不匹配，不写死数字
        bl_path.write_text(json.dumps(bl, ensure_ascii=False, indent=2) + "\n",
                           encoding="utf-8")
        code, out, err = self.check(root)
        self.assertEqual(code, 1)
        self.assertIn("rules_version", err)
        code, out, err = self.rewrite_baseline(root)
        self.assertEqual(code, 0, out + err)
        code, out, err = self.check(root)
        self.assertEqual(code, 0, out + err)

    def test_report_output_is_stable(self):
        root = self.make_tree(BASE_TREE)
        code1, out1, _ = run_tool("--json", "--no-time", "--root", str(root))
        code2, out2, _ = run_tool("--json", "--no-time", "--root", str(root))
        self.assertEqual(code1, 0)
        self.assertEqual(code2, 0)
        self.assertEqual(out1, out2)
        code, _, err = run_tool("--report", str(root / "r1.json"), "--no-time",
                                "--root", str(root))
        self.assertEqual(code, 0, err)
        code, _, err = run_tool("--report", str(root / "r2.json"), "--no-time",
                                "--root", str(root))
        self.assertEqual(code, 0, err)
        self.assertEqual((root / "r1.json").read_bytes(), (root / "r2.json").read_bytes())
        # 不带 --no-time 时两次仅 generated_at 不同
        _, a, _ = run_tool("--json", "--root", str(root))
        _, b, _ = run_tool("--json", "--root", str(root))
        ja, jb = json.loads(a), json.loads(b)
        self.assertTrue(ja.pop("generated_at"))
        self.assertTrue(jb.pop("generated_at"))
        self.assertEqual(json.dumps(ja, sort_keys=True), json.dumps(jb, sort_keys=True))

    def test_z_index_variants(self):
        files = {"src/overlay/16-z.js":
                 'var a = ".a{z-index:2147483647}";\n'
                 'el.style.zIndex = "2147483647";\n'
                 'var b = ".b{z-index:var(--zu-ui-z-modal,2147483647)}";\n'
                 'var c = ".c{z-index:50}";\n'}
        root = self.make_tree(files)
        rep = self.report(root)
        rules = rep["surfaces"]["desktop"]["files"]["src/overlay/16-z.js"]
        self.assertEqual(rules["z-index-raw-high"]["count"], 2)
        fps = set(h["fingerprint"] for h in rules["z-index-raw-high"]["hits"])
        self.assertEqual(fps, {fp_of("z-index-raw-high", "z-index:2147483647"),
                               fp_of("z-index-raw-high", 'zIndex = "2147483647')})

    def test_hit_in_file_absent_from_baseline_fails(self):
        """基线里没有条目的文件一旦出现命中即新违规（新文件不能自带额度）。"""
        root = self.make_tree(BASE_TREE)
        self.write_baseline(root)
        (root / "src/overlay/09-brand-new.js").write_text('var css = ".n{color:#123456}";\n',
                                                           encoding="utf-8")
        code, out, err = self.check(root)
        self.assertEqual(code, 1, out + err)
        self.assertIn("src/overlay/09-brand-new.js:1", out)
        self.assertIn("基线 无条目 → 候选 1", out)

    def test_unscanned_file_in_exclusive_dir_fails(self):
        """把违规挪进排他目录里的未扫文件（notes.txt / *.bak / 子目录）等于逃逸：三种写入与检查都必须拒绝。"""
        root = self.make_tree(BASE_TREE)
        self.write_baseline(root)
        (root / "src/overlay/notes.txt").write_text('.x{color:#fff}\n', encoding="utf-8")
        code, out, err = self.check(root)
        self.assertEqual(code, 1, out + err)
        self.assertIn("[未扫文件] src/overlay/notes.txt", out)
        self.assertIn("未扫文件 1 处", out)
        code, out, err = self.update(root)
        self.assertEqual(code, 1, out + err)
        self.assertIn("拒绝 --update-baseline", out + err)
        code, out, err = self.rewrite_baseline(root)
        self.assertEqual(code, 1, out + err)
        self.assertIn("拒绝 --write-baseline", out + err)
        rep = self.report(root)
        self.assertEqual(rep["unscanned_files_in_exclusive_dirs"], ["src/overlay/notes.txt"])
        (root / "src/overlay/notes.txt").unlink()
        (root / "src/overlay/11-beta.js.bak").write_text('var css = ".b{color:#fff}";\n', encoding="utf-8")
        (root / "src/mobile/sub").mkdir(parents=True, exist_ok=True)
        (root / "src/mobile/sub/01-x.js").write_text('var css = ".m{color:#fff}";\n', encoding="utf-8")
        code, out, err = self.check(root)
        self.assertEqual(code, 1, out + err)
        self.assertIn("[未扫文件] src/overlay/11-beta.js.bak", out)
        self.assertIn("[未扫文件] src/mobile/sub/01-x.js", out)
        self.assertIn("未扫文件 2 处", out)

    def test_hidden_files_in_exclusive_dir_are_ignored(self):
        root = self.make_tree(BASE_TREE)
        self.write_baseline(root)
        (root / "src/overlay/.DS_Store").write_bytes(b"\x00")
        (root / "src/mobile/.keep").write_text("", encoding="utf-8")
        code, out, err = self.check(root)
        self.assertEqual(code, 0, out + err)
        self.assertEqual(self.report(root)["unscanned_files_in_exclusive_dirs"], [])

    def test_token_decl_values_are_exempt_but_same_text_elsewhere_counts(self):
        """v2 例外 3：--zu-ui-* 声明值里的颜色 / 字号不计；同文本出现在声明之外照常计数。"""
        registry = {"src/overlay/00-ui-a-tokens-and-icons.js":
                    'var ZU_TOKENS = {\n  color: { "c-text": { host: "--color-foreground", fallback: "#f5f5f5" },\n'
                    '    "c-surface": { host: "--color-card", fallback: "#2b2b2b" } },\n'
                    '  fs: { "fs-base": "var(--text-ui-base,14px)" }\n};\n'}
        files = dict(registry)
        files["wb-overlay.cjs"] = (
            "    + '--zu-ui-c-text:rgba(255,255,255,.94);'\n"        # 已注册：不计
            "    + '--zu-ui-c-surface:#1c1c20;'\n"                  # 已注册：不计
            "    + '--zu-ui-fs-base:12px;'\n"                       # 已注册：不计
            "    + '--zu-ui-c-not-registered:#fff;'\n"              # 未注册：计
            "    + 'color:rgba(255,255,255,.94)}'\n"                # 声明之外：计
            "    + 'color:var(--zu-ui-c-text,#fff)}'\n")            # 消费写法的回退位：不计
        root = self.make_tree(files)
        rep = self.report(root)
        rules = rep["surfaces"]["workbuddy"]["files"]["wb-overlay.cjs"]
        self.assertEqual(rules["raw-color"]["count"], 2, rules)
        self.assertEqual(sorted(h["line"] for h in rules["raw-color"]["hits"]), [4, 5])   # 第 4 行未注册、第 5 行声明之外
        self.assertEqual(("font-size-raw" in rules), False, rules)
        # 读不到注册表时不豁免任何声明
        (root / "src/overlay/00-ui-a-tokens-and-icons.js").unlink()
        rules = self.report(root)["surfaces"]["workbuddy"]["files"]["wb-overlay.cjs"]
        self.assertEqual(rules["raw-color"]["count"], 4, rules)
        # font-size-raw / font-family-hardcoded 只匹配属性名 font-size: / font-family:，自定义属性声明
        # `--zu-ui-fs-base:12px` 本身不会被这两条规则命中——豁免对它们形同虚设但也无害
        self.assertEqual(("font-size-raw" in rules), False, rules)

    def test_exempt_hit_in_baseline_does_not_raise_rename(self):
        """被 exceptions 豁免的命中不进基线 files；旧基线若已含，另一文件出现同指纹也不得被误判成疑似重命名。"""
        files = {"src/overlay/10-alpha.js": 'var css = ".a{<svg width=\"1\"></svg>}";\n',
                 "plugins/zcode-token-usage-statusbar/extension-view-context.js":
                     '<!doctype html><svg width="1"></svg>\n'}
        root = self.make_tree(files)
        bl_path = root / "bl.json"
        code, out, err = run_tool("--write-baseline", "--from-root", str(root), "--base-sha", BASE_SHA,
                                  "--baseline", str(bl_path))
        self.assertEqual(code, 0, out + err)
        # 登记例外：alpha.js 里的 <svg
        fp = fp_of("inline-svg", "<svg")
        bl = json.loads(bl_path.read_text(encoding="utf-8"))
        bl["exceptions"].append({"path": "src/overlay/10-alpha.js", "rule": "inline-svg",
                                 "fingerprint": fp, "reason": "fixture", "owner": "test"})
        bl_path.write_text(json.dumps(bl, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        code, out, err = run_tool("--write-baseline", "--from-root", str(root), "--base-sha", BASE_SHA,
                                  "--baseline", str(bl_path))
        self.assertEqual(code, 0, out + err)
        bl = json.loads(bl_path.read_text(encoding="utf-8"))
        self.assertEqual(("src/overlay/10-alpha.js" in bl["files"]), False, bl["files"].keys())
        code, out, err = self.check(root, baseline=str(bl_path))
        self.assertEqual(code, 0, out + err)
        self.assertNotIn("疑似重命名", out)
        # 旧式基线（files 里仍记着被豁免的命中）同样不得误判
        bl["files"]["src/overlay/10-alpha.js"] = {"inline-svg": {fp: 1}}
        bl_path.write_text(json.dumps(bl, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        code, out, err = self.check(root, baseline=str(bl_path))
        self.assertEqual(code, 0, out + err)
        self.assertNotIn("疑似重命名", out)

    def test_missing_baseline_is_usage_error(self):
        root = self.make_tree(BASE_TREE)
        code, out, err = self.check(root, baseline=str(root / "nope.json"))
        self.assertEqual(code, 2)
        self.assertIn("无基线", out + err)


if __name__ == "__main__":
    unittest.main()
