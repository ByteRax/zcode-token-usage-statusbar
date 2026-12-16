# -*- coding: utf-8 -*-
"""油猴脚本构建回归：临时构建验证完整桌面产物按字节嵌入。

产物不入库：默认落 dist/，--out-dir 另指目录；两变体的更新地址指向
最新正式 Release 的同名资产。全部用例在临时目录构建，不在仓库根留 .user.js。
"""
import contextlib
import io
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from tests.helpers.py_test_support import load_module

ROOT = Path(__file__).resolve().parents[1]
ASSET_BASE = "https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/"
RELEASE, DEBUG = "zusage-mobile.user.js", "zusage-mobile.debug.user.js"
FIXTURE_DESCRIPTION = "// @description  临时构建夹具\n"
META = (
    "// ==UserScript==\n"
    "// @name         ZCode 用量状态条（远控中继接收端）\n"
    f"{FIXTURE_DESCRIPTION}"
    f"// @downloadURL  {ASSET_BASE}{RELEASE}\n"
    f"// @updateURL    {ASSET_BASE}{RELEASE}\n"
    "// ==/UserScript==\n"
)
MOBILE = META + "var DEBUG_BUILD = __ZM_DEBUG__;\nvar OVERLAY_CODE = __ZM_OVERLAY_SOURCE__;\n"


def write(root, rel, text):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))
    return path


def embedded(source):
    marker = "var OVERLAY_CODE = "
    start = source.index(marker) + len(marker)
    value, _ = json.JSONDecoder().raw_decode(source[start:])
    return value.encode("utf-8")


def metadata(source):
    """元数据头里 name/description/downloadURL/updateURL 各恰一行时的取值。"""
    header, end, body = source.partition("// ==/UserScript==")
    fields = {}
    for key in ("name", "version", "description", "downloadURL", "updateURL"):
        matches = [line for line in header.splitlines() if line.split()[:2] == ["//", "@" + key]]
        fields[key] = matches[0].split(maxsplit=2)[2] if len(matches) == 1 else None
    return fields, end, body


# §17.2 注入行为夹具：仿 tests/mobile-userscript-behavior.test.cjs 的受控 DOM，在 node:vm
# 里运行真实构建产物；appendChild 只捕获 script.textContent 不执行（不受信任脚本不运行），
# 随后以桩声明满足 loadOverlay 的激活检查，脚本得以完整跑完加载路径。
VM_INJECT_HARNESS = r"""'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const userscript = fs.readFileSync(process.argv[2], 'utf8');
const expected = fs.readFileSync(process.argv[3]);
const injected = [];
const sandbox = {};
class Events {
  constructor() { this.events = {}; }
  addEventListener(type, fn) { (this.events[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.events[type] = (this.events[type] || []).filter((x) => x !== fn); }
  emit(type) { for (const fn of [...(this.events[type] || [])]) fn.call(this, { currentTarget: this, target: this }); }
}
class Node extends Events {
  constructor(tag) {
    super(); this.tagName = tag; this.children = []; this.parentNode = null;
    this.style = {}; this.textContent = ''; this.className = '';
  }
  appendChild(child) {
    this.children.push(child); child.parentNode = this;
    if (child.tagName === 'script') {
      injected.push(Buffer.from(child.textContent, 'utf8'));
      sandbox.window.__zusageOverlay = true;
      sandbox.window.__zusageUpdate = () => {};
      sandbox.window.__zusageDispose = () => {};
    }
    return child;
  }
  removeChild(child) { this.children = this.children.filter((c) => c !== child); child.parentNode = null; }
}
class WS { constructor() { this.readyState = 1; this.sent = []; } send(data) { this.sent.push(data); } close() {} }
class FakeWorker { constructor() {} }
let timerId = 0;
const timers = new Map();
const setTimer = (fn) => { const id = ++timerId; timers.set(id, fn); return { unref() {} }; };
Object.assign(sandbox, {
  document: Object.assign(new Events(), { readyState: 'complete',
    createElement: (tag) => new Node(tag), head: new Node('head'), body: new Node('body'),
    documentElement: new Node('html') }),
  WebSocket: WS, Worker: FakeWorker, SharedWorker: FakeWorker, URL, Date,
  __zusagePluginState: undefined,
  localStorage: { getItem: () => null, setItem: () => {} },
  location: { href: 'https://zcode.z.ai/remote/?sid=d_device', search: '?sid=d_device', reload() {} },
  atob: (text) => Buffer.from(text, 'base64').toString('binary'),
  console: { info() {} },
  addEventListener() {}, removeEventListener() {},
  setInterval: setTimer, setTimeout: setTimer, clearInterval() {}, clearTimeout() {},
  fetch() { throw new Error('network code download forbidden'); },
});
sandbox.window = sandbox;
vm.runInContext(userscript, vm.createContext(sandbox), { filename: 'userscript-under-test.user.js' });
const pass = injected.length === 1 && injected[0].equals(expected);
process.stdout.write(JSON.stringify({ pass, injected: injected.length }) + '\n');
process.exit(pass ? 0 : 1);
"""


class MobileUserscriptBuildTests(unittest.TestCase):
    def setUp(self):
        self.mod = load_module("build_mobile_userscript", ROOT / "scripts" / "build_mobile_userscript.py")
        self.desktop = load_module("mobile_test_build_overlay", ROOT / "scripts" / "build_overlay.py")
        # mobile 口径与 build_mobile_userscript.desktop_bytes 同源：排除 05-theme-*（R15，移动端不可达）
        self.desktop_mobile = lambda src_dir=None: self.desktop.assemble_bytes(src_dir or (ROOT / "src" / "overlay"), exclude_prefixes=("05-theme",))[0]

    def fixture(self, root, mobile=MOBILE, overlay="(() => { window.exact = '桌面'; })();\n"):
        write(root, "src/mobile/00-meta.js", mobile)
        write(root, "src/overlay/00-boot.js", overlay)
        return root / "src/mobile", root / "src/overlay"

    def run_main(self, root, args=None):
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            code = self.mod.main(args or [], root=root)
        return code, output.getvalue()

    def product(self, root, name):
        return root / "dist" / name

    def assert_root_has_no_products(self, root):
        for name in (RELEASE, DEBUG):
            self.assertFalse((root / name).exists(), f"{name} 不得写在项目根目录")

    def test_current_source_builds_both_variants_into_dist_with_exact_overlay_and_release_urls(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            shutil.copytree(ROOT / "src/mobile", root / "src/mobile")
            shutil.copytree(ROOT / "src/overlay", root / "src/overlay")
            code, _ = self.run_main(root)
            self.assertEqual(code, 0)
            self.assert_root_has_no_products(root)
            built = {name: self.product(root, name).read_bytes().decode("utf-8") for name in (RELEASE, DEBUG)}
            self.assertEqual(sorted(path.name for path in (root / "dist").iterdir()), sorted((RELEASE, DEBUG)))

        expected_overlay = self.desktop_mobile()
        source_version = metadata((ROOT / "src/mobile/00-meta.js").read_text(encoding="utf-8"))[0]["version"]
        variants = []
        for name, flag in ((RELEASE, "false"), (DEBUG, "true")):
            source = built[name]
            self.assertTrue(embedded(source) == expected_overlay, f"{name} 内嵌 overlay 字节不一致")
            fields, end, body = metadata(source)
            self.assertTrue(end, f"{name} 缺少元数据结束标记")
            # 两变体各自指向最新正式 Release 的同名资产：调试版更新后仍是调试版
            self.assertEqual((fields["downloadURL"], fields["updateURL"]), (ASSET_BASE + name,) * 2, name)
            self.assertEqual(fields["version"], source_version, "构建不改 @version")
            switch = f"var DEBUG_BUILD = {flag};"
            self.assertEqual(body.count(switch), 1, name)
            variants.append((fields, body.replace(switch, "var DEBUG_BUILD = false;", 1)))

        release_fields, release_body = variants[0]
        debug_fields, debug_body = variants[1]
        self.assertNotEqual(release_fields["name"], debug_fields["name"])
        self.assertNotEqual(release_fields["description"], debug_fields["description"])
        self.assertEqual(release_fields["version"], debug_fields["version"])
        self.assertTrue(release_body == debug_body, "两版主体只应在调试开关处不同")

    def test_products_are_ignored_and_never_tracked(self):
        ignored = [line.strip() for line in (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()]
        for pattern in ("dist/", RELEASE, DEBUG):
            self.assertIn(pattern, ignored)
        if not shutil.which("git"):
            self.skipTest("git 不可用：无法核对产物未被跟踪")
        for args in (["ls-files", "--", "zusage-mobile*.user.js", "dist"],
                     ["check-ignore", "-q", "--", RELEASE], ["check-ignore", "-q", "--", DEBUG],
                     ["check-ignore", "-q", "--", "dist/zusage-mobile.user.js"]):
            with self.subTest(args=args):
                proc = subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True,
                                      encoding="utf-8", timeout=60)
                if proc.returncode not in (0, 1):
                    self.skipTest("不在 git 工作树里：" + proc.stderr.strip())
                if args[0] == "ls-files":
                    self.assertEqual((proc.returncode, proc.stdout), (0, ""))
                else:
                    self.assertEqual(proc.returncode, 0, "git 应忽略 " + args[-1])
        for name in (RELEASE, DEBUG):
            self.assertFalse((ROOT / name).exists(), "仓库根不保留油猴产物")

    def test_build_returns_both_variants_without_writing(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            self.fixture(root)
            variants = self.mod.build(root)
            self.assertEqual([name for name, _ in variants], [RELEASE, DEBUG])
            self.assertFalse((root / "dist").exists(), "build() 只组装，不写文件")
            self.assertEqual(self.run_main(root)[0], 0)
            for name, data in variants:
                self.assertEqual(self.product(root, name).read_bytes(), data)

    def test_desktop_sync_neither_builds_nor_consumes_userscript_products(self):
        sync = load_module("mobile_test_sync_plugin", ROOT / "sync_plugin.py")
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            self.fixture(root)
            (root / "scripts").mkdir()
            for name in ("build_overlay.py", "build_mobile_userscript.py", "js_strip_comments.py"):
                shutil.copyfile(ROOT / "scripts" / name, root / "scripts" / name)
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertTrue(sync._maybe_build_bundles(root))
            self.assertFalse((root / "dist").exists(), "桌面同步不构建油猴脚本")
            self.assertEqual(self.run_main(root, ["--check"])[0], 1)
            self.assertFalse((root / "dist").exists(), "--check 不写文件也不建目录")
            self.assertEqual(self.run_main(root)[0], 0)
            self.assertEqual(self.run_main(root, ["--check"])[0], 0)
            self.assert_root_has_no_products(root)
            products = [self.product(root, name) for name in (RELEASE, DEBUG)]

            def snapshot():
                return [(p.read_bytes(), p.stat().st_mtime_ns) for p in products]

            before = snapshot()
            write(root, "src/overlay/00-boot.js", "(() => { window.exact = 'updated'; })();\n")
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertTrue(sync._maybe_build_bundles(root))
                self.assertTrue(sync._maybe_build_bundles(root, check_only=True))
            overlay = (root / "overlay.js").read_bytes()
            self.assertIn(b"'updated'", overlay)
            self.assertEqual(snapshot(), before, "桌面同步不碰脚本产物")
            self.assertEqual(self.run_main(root, ["--check"])[0], 1, "桌面源码变了，脚本产物随即过期")
            self.assertEqual(snapshot(), before, "--check 只读")
            self.assertEqual(self.run_main(root)[0], 0)
            self.assertEqual(self.run_main(root, ["--check"])[0], 0)
            for product in products:
                self.assertEqual(embedded(product.read_text(encoding="utf-8")), overlay)

    def test_source_order_and_version_ledger_use_same_desktop_builder(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            # fixture 同时含 06-+12- 分片会触发 build_overlay 的 _CLOSURE_ANCHORS 双层闭包
            # 校验（ac502a3 起），三处锚点字符串需在夹具内容中齐备
            mobile_dir, overlay_dir = self.fixture(root, overlay="(function () {\n// first\n")
            ledger = ('  /* VERSION 台账\n   * v1 baseline\n   * → v2 newer\n   */\n'
                      '  var VERSION = "v2";\n'
                      '  function spawnInstance(scope) { return scope; }\n')
            write(root, "src/overlay/06-styles.js", ledger)
            write(root, "src/overlay/12-end.js", "instances.push(api);\n})();\n")
            write(root, "overlay.js", "stale generated product")
            common = self.mod.assemble(mobile_dir, overlay_dir)
            expected = self.desktop_mobile(overlay_dir)
            self.assertEqual(embedded(common), expected)
            self.assertIn(b'var VERSION = "v2";   //v1 baseline', expected)
            self.assertNotIn(b"stale generated product", embedded(common))

    def test_release_urls_agree_across_builder_meta_and_settings_page(self):
        """正式版地址是三处独立字面量（构建器常量、src/mobile/00-meta.js、⚙ 设置页的输入框）：漏改任何一处都在这里变红。"""
        mod = self.mod
        self.assertTrue(mod.RELEASE_URL.startswith(mod.ASSET_BASE))
        self.assertEqual(mod.DEBUG_URL, mod.RELEASE_URL.replace(RELEASE, DEBUG), "调试版只差文件名")
        meta = (ROOT / "src" / "mobile" / "00-meta.js").read_text(encoding="utf-8")
        self.assertEqual(meta.count("// @downloadURL  " + mod.RELEASE_URL + "\n"), 1, "meta @downloadURL")
        self.assertEqual(meta.count("// @updateURL    " + mod.RELEASE_URL + "\n"), 1, "meta @updateURL")
        shard = (ROOT / "src" / "overlay" / "06-instance-dom-and-styles.js").read_text(encoding="utf-8")
        self.assertEqual(shard.count('value="' + mod.RELEASE_URL + '"'), 1, "设置页「正式版脚本链接」")
        for text, name in ((meta, "00-meta.js"), (shard, "06 分片")):
            self.assertNotIn("raw.githubusercontent.com/ByteRax/zcode-token-usage-statusbar/main/zusage", name)

    def test_embedded_literal_roundtrips_quotes_backslashes_unicode_and_html(self):
        text = 'var s = "// </script> quotes \\" ` ${doNotRun()} \\\\ \u2028 \u2029 中文";\n(() => {})();\n'
        with tempfile.TemporaryDirectory() as td:
            mobile_dir, overlay_dir = self.fixture(Path(td), overlay=text)
            common = self.mod.assemble(mobile_dir, overlay_dir)
            self.assertEqual(embedded(common), text.encode("utf-8"))
            self.assertNotIn("</script>", common)

    def test_injected_code_at_dom_entry_matches_frozen_overlay_bytes(self):
        """§17.2：真实构建产物在 VM 受控 DOM 里跑完整加载路径，注入入口（script.textContent
        随 appendChild 交付）收到的代码与冻结 overlay 字节逐字节一致；两变体分别验证。
        夹具只捕获不执行，不受信任脚本不运行。"""
        node = shutil.which("node")
        if not node:
            self.skipTest("node 不可用：无法运行 VM 注入夹具")
        common = self.mod.assemble(self.mod.SRC_DIR, self.mod.OVERLAY_SRC_DIR)
        # 油猴注入的是 desktop_bytes() 的 R15 口径（排除 05-theme-*），不是全量桌面 overlay
        frozen = self.desktop_mobile()
        with tempfile.TemporaryDirectory() as td:
            harness = Path(td) / "vm_inject_harness.cjs"
            harness.write_text(VM_INJECT_HARNESS, encoding="utf-8")
            for name, source in ((RELEASE, self.mod.finalize(common, False)),
                                 (DEBUG, self.mod.finalize(common, True))):
                script = Path(td) / name
                script.write_bytes(source.encode("utf-8"))
                # 期望字节单独落盘：夹具按字节读，不经过 Python 字符串再编码
                expected_path = Path(td) / (name + ".expected")
                expected_path.write_bytes(frozen)
                with self.subTest(name):
                    proc = subprocess.run([node, str(harness), str(script), str(expected_path)],
                                          capture_output=True, text=True, encoding="utf-8", timeout=60)
                    self.assertEqual(proc.returncode, 0, proc.stderr or proc.stdout)

    def test_desktop_css_extraction_anchors_are_no_longer_required(self):
        with tempfile.TemporaryDirectory() as td:
            mobile_dir, overlay_dir = self.fixture(Path(td), overlay="/* no mobile anchors or MC_BANDS */\n(() => {})();\n")
            common = self.mod.assemble(mobile_dir, overlay_dir)
            self.assertEqual(embedded(common), self.desktop_mobile(overlay_dir))

    def test_mobile_or_desktop_invalid_sources_fail_before_writing_products(self):
        cases = [
            ("src/mobile/stray.js", b"// stray", "命名"),
            ("src/mobile/10-empty.js", b"", "为空"),
            ("src/mobile/10-invalid.js", b"\xff", "utf-8"),
            ("src/overlay/stray.js", b"// stray", "命名"),
            ("src/overlay/10-empty.js", b"", "为空"),
            ("src/overlay/10-invalid.js", b"\xff", "UTF-8"),
        ]
        for rel, data, message in cases:
            with self.subTest(rel=rel), tempfile.TemporaryDirectory() as td:
                root = Path(td)
                self.fixture(root)
                write(root, "dist/" + RELEASE, "keep regular")
                write(root, "dist/" + DEBUG, "keep debug")
                (root / rel).write_bytes(data)
                code, output = self.run_main(root)
                self.assertEqual(code, 1)
                self.assertIn(message, output)
                self.assertEqual(self.product(root, RELEASE).read_text(), "keep regular")
                self.assertEqual(self.product(root, DEBUG).read_text(), "keep debug")
                self.assert_root_has_no_products(root)

    def test_missing_or_duplicate_overlay_placeholder_fails(self):
        for text in (MOBILE.replace("var OVERLAY_CODE = __ZM_OVERLAY_SOURCE__;", ""), MOBILE + "var OVERLAY_CODE = __ZM_OVERLAY_SOURCE__;\n"):
            with self.subTest(text=text), tempfile.TemporaryDirectory() as td:
                dirs = self.fixture(Path(td), mobile=text)
                with self.assertRaisesRegex(self.mod.BuildError, "__ZM_OVERLAY_SOURCE__"):
                    self.mod.assemble(*dirs)

    def test_debug_placeholder_and_metadata_fail_fast(self):
        # 地址与调试开关两变体都要有；@name 与唯一的 @description 只有调试版改写它们
        both = ("var DEBUG_BUILD = __ZM_DEBUG__;", "// @downloadURL  " + ASSET_BASE + RELEASE,
                "// @updateURL    " + ASSET_BASE + RELEASE)
        debug_only = (self.mod.DEBUG_NAME_REPL[0], FIXTURE_DESCRIPTION)
        cases = [(debug, f"missing {line}", MOBILE.replace(line, ""))
                 for lines, debug in ((both, False), (both, True), (debug_only, True)) for line in lines]
        cases.append((True, "duplicate @description", MOBILE.replace(FIXTURE_DESCRIPTION, FIXTURE_DESCRIPTION * 2)))
        for debug, label, text in cases:
            with self.subTest(debug=debug, label=label), tempfile.TemporaryDirectory() as td:
                dirs = self.fixture(Path(td), mobile=text)
                common = self.mod.assemble(*dirs)
                with self.assertRaises(self.mod.BuildError):
                    self.mod.finalize(common, debug)

    def test_unknown_executable_placeholder_fails(self):
        with tempfile.TemporaryDirectory() as td:
            dirs = self.fixture(Path(td), mobile=MOBILE + "var left = __ZM_UNEXPECTED__;\n")
            with self.assertRaisesRegex(self.mod.BuildError, "__ZM_UNEXPECTED__"):
                self.mod.assemble(*dirs)

    def test_build_check_and_drift_use_temporary_products(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            self.fixture(root)
            code, _ = self.run_main(root)
            self.assertEqual(code, 0)
            code, _ = self.run_main(root, ["--check"])
            self.assertEqual(code, 0)
            release, debug = self.product(root, RELEASE), self.product(root, DEBUG)
            saved = release.read_bytes()
            release.write_bytes(saved + b"\n// drift\n")
            before = (release.read_bytes(), debug.read_bytes())
            code, output = self.run_main(root, ["--check"])
            self.assertEqual(code, 1)
            self.assertIn(release.name, output)
            self.assertEqual((release.read_bytes(), debug.read_bytes()), before, "--check must be read-only")
            self.assertEqual(self.run_main(root)[0], 0)
            self.assertEqual(release.read_bytes(), saved)
            debug.unlink()
            self.assertEqual(self.run_main(root, ["--check"])[0], 1)
            self.assertFalse(debug.exists())
            self.assert_root_has_no_products(root)

    def test_out_dir_builds_elsewhere_and_check_reads_that_directory(self):
        with tempfile.TemporaryDirectory() as td:
            root, elsewhere, other = Path(td) / "root", Path(td) / "elsewhere", Path(td) / "other"
            root.mkdir()
            self.fixture(root)
            self.assertEqual(self.run_main(root, ["--out-dir", str(elsewhere)])[0], 0)
            self.assertEqual(sorted(path.name for path in elsewhere.iterdir()), sorted((RELEASE, DEBUG)))
            self.assertFalse((root / "dist").exists(), "--out-dir 指定后不再落 dist/")
            self.assert_root_has_no_products(root)
            self.assertEqual(self.run_main(root, ["--check", "--out-dir", str(elsewhere)])[0], 0)
            # 核对的是指定目录：没构建过的目录不通过，也不被顺手创建或补写
            self.assertEqual(self.run_main(root, ["--check", "--out-dir", str(other)])[0], 1)
            self.assertFalse(other.exists())
            self.assertEqual(self.run_main(root, ["--check"])[0], 1)
            self.assertFalse((root / "dist").exists())
            # 等号写法与相对路径（相对当前工作目录）
            self.assertEqual(self.run_main(root, ["--out-dir=" + str(other)])[0], 0)
            self.assertTrue((other / RELEASE).is_file())
            cwd = os.getcwd()
            try:
                os.chdir(td)
                self.assertEqual(self.run_main(root, ["--out-dir", "relative"])[0], 0)
                self.assertTrue((Path(td) / "relative" / DEBUG).is_file())
                self.assertEqual(self.run_main(root, ["--check", "--out-dir", "relative"])[0], 0)
            finally:
                os.chdir(cwd)
            drifted = elsewhere / DEBUG
            drifted.write_bytes(drifted.read_bytes() + b"\n// drift\n")
            before = drifted.read_bytes()
            self.assertEqual(self.run_main(root, ["--check", "--out-dir", str(elsewhere)])[0], 1)
            self.assertEqual(drifted.read_bytes(), before, "--check 不改写手改过的产物")

    def test_unknown_cli_option_does_not_create_products(self):
        for args in (["--unknown"], ["--out-dir"], ["--out-dir", "  "], ["--out-dir="], ["--out-dir=", "--check"]):
            with self.subTest(args=args), tempfile.TemporaryDirectory() as td:
                root = Path(td)
                self.fixture(root)
                code, output = self.run_main(root, args)
                self.assertEqual(code, 2, output)
                self.assertIn("--out-dir", output)
                self.assertFalse((root / "dist").exists())
                self.assert_root_has_no_products(root)
                self.assertEqual([path.name for path in root.iterdir()], ["src"])


if __name__ == "__main__":
    unittest.main()
