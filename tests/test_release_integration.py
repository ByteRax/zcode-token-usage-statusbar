# -*- coding: utf-8 -*-
"""Build and unpack real repository sources without Git, network or installed runtime access."""
import copy
import hashlib
import importlib.util
import json
import locale
import os
from pathlib import Path
import re
import socket
import subprocess
import shutil
import sys
import tempfile
import unittest
from unittest import mock
import zipfile

from tests.helpers.py_test_support import real_node

ROOT = Path(__file__).resolve().parents[1]
REPOSITORY = "release-fixture/zcode-token-usage-statusbar"
HEAD = "0123456789abcdef0123456789abcdef01234567"
# 在任何测试打补丁之前捕获真实 Popen：对抗测试的工作树/HEAD 变更（commit/tag）要用它绕开只读门。
REAL_POPEN = subprocess.Popen


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    module = importlib.util.module_from_spec(spec)
    # Importing fixture copies must not introduce __pycache__ into the release tree.
    with mock.patch.object(sys, "dont_write_bytecode", True):
        spec.loader.exec_module(module)
    return module


class ReleaseIntegrationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.root = self.base / "repository"
        self.root.mkdir()
        home = self.base / "home"
        home.mkdir()
        # No real HOME, credentials, git configuration, cache or external command is available.
        # 唯一放行的外部命令是转换验证裁判的 node（发版 preflight 现在强制要求它，fail-closed）：
        # 裁判只吃 stdin 的 JSON、跑 vendored acorn 解析，网络仍被 socket 桩拦死。
        # 裁判用的 node 与验证器同一条解析（PATH 上没有时取 ZUSAGE_TEST_NODE——Windows 开发机只有宿主自带的 ZCode.exe；
        # WDA-301）：环境被清空，所以这个变量要显式带进沙箱。
        node_exe = real_node()
        node_dir = os.path.dirname(node_exe or "")
        real_popen = subprocess.Popen

        def guarded_popen(args, *rest, **kwargs):
            # 只放行裁判的 node 与只读的 git cat-file（HEAD 快照构建用，本地对象库、无网络）
            git_ro = args and args[0] == "git" and args[1:3] == ["cat-file", "blob"]
            if not (args and git_ro or (args and node_exe and str(args[0]) == node_exe)):
                raise AssertionError("external command forbidden")
            return real_popen(args, *rest, **kwargs)

        for patcher in (
                mock.patch.object(sys, "dont_write_bytecode", True),
                mock.patch.object(tempfile, "tempdir", str(self.base)),
                mock.patch.dict(os.environ, {"HOME": str(home), "USERPROFILE": str(home),
                    "XDG_CONFIG_HOME": str(home), "XDG_CACHE_HOME": str(home),
                    "TMPDIR": str(self.base), "PYTHONDONTWRITEBYTECODE": "1",
                    "PATH": node_dir,
                    **({"ZUSAGE_TEST_NODE": node_exe} if node_exe and not shutil.which("node") else {})}, clear=True),
                mock.patch.object(subprocess, "Popen", side_effect=guarded_popen),
                mock.patch.object(socket, "socket", side_effect=AssertionError("network forbidden")),
                mock.patch.object(socket, "create_connection", side_effect=AssertionError("network forbidden"))):
            patcher.start()
            self.addCleanup(patcher.stop)
        source_tool = load_module("integration_source_release_tool", ROOT / "release_tool.py")
        self.source_bytes = {}
        # Explicit whitelist only: never copy repository state, local usage or cached files.
        for name in source_tool.NAMES:
            if name.startswith(source_tool.PREFIX):
                relative = name[len(source_tool.PREFIX):]
                if relative in source_tool.SYNC_FILES:
                    source = ROOT / relative
                else:
                    source = ROOT / name
            else:
                source = ROOT / name
            self.assertFalse(source.is_symlink(), str(source))
            content = source.read_bytes()
            self.source_bytes[name] = content
            destination = self.root / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(content)
        for name in source_tool.SYNC_FILES:
            (self.root / name).write_bytes(self.source_bytes[source_tool.PREFIX + name])
        (self.root / "release_tool.py").write_bytes((ROOT / "release_tool.py").read_bytes())
        # 构建脚本按「自身同目录」路径载入的共享模块也要进夹具仓库：#943 起产物在构建期去注释，
        # scripts/build_overlay.py 缺了 scripts/js_strip_comments.py 会在 publish 的现建步骤（先于
        # preflight）抛 FileNotFoundError，三条 publish 用例全红（每日巡检 2026-12-16 WDA-269）。
        (self.root / "scripts").mkdir(exist_ok=True)
        (self.root / "scripts/js_strip_comments.py").write_bytes(
            (ROOT / "scripts/js_strip_comments.py").read_bytes())
        # repo_identity.py 同理：build_mobile_userscript/build_skill_asset 以 with_name
        # 载入的单点仓名常量，夹具缺它会在 publish 现建步骤抛 FileNotFoundError。
        (self.root / "scripts/repo_identity.py").write_bytes(
            (ROOT / "scripts/repo_identity.py").read_bytes())
        # 油猴脚本不入库、publish 时按发布源码现建：夹具带真实构建输入
        # （两个构建脚本、mobile 分片与桌面分片），它们不进 ZIP，所以不并入 source_bytes。
        self.script_bytes = {}
        self.script_bytes[".gitattributes"] = b"* text=auto\n"
        for name in ("scripts/build_overlay.py", "scripts/build_mobile_userscript.py",
                     "scripts/js_strip_comments.py", "scripts/repo_identity.py",
                     # preflight 的独立转换验证（fail-closed）要求六产物构建链与裁判全套在场
                     "scripts/verify_js_transform.py", "scripts/verify_js_transform.cjs",
                     ):   # 主题包预检的裁决器位置放替身（真裁决器要主题源与严格信任根，夹具里必红）
            self.script_bytes[name] = (ROOT / name).read_bytes()
        self.script_bytes["scripts/theme_pkg.py"] = (ROOT / "tests" / "fixtures" / "theme-pkg" / "theme-pkg-preflight-stub.py").read_bytes()
        for extra in ("build_quota.py", "build_puller.py", "build_sysmon.py", "build_pet.py", "build_market.py"):
            self.script_bytes["scripts/" + extra] = (ROOT / "scripts" / extra).read_bytes()
        for path in sorted((ROOT / "scripts" / "vendor").rglob("*")):
            if path.is_file():
                self.script_bytes[path.relative_to(ROOT).as_posix()] = path.read_bytes()
        # 五个非 overlay 产物用真实分片树：preflight 的产物级绑定要求
        # 产物字节 == 同一转换的现建输出，真实产物配真实分片才一致（2026-12-15 二轮审查 F2）。
        for folder in ("src/quota", "src/puller", "src/sysmon", "src/pet", "src/market"):
            for path in sorted((ROOT / folder).rglob("*")):
                if path.is_file():
                    self.script_bytes[path.relative_to(ROOT).as_posix()] = path.read_bytes()
        for folder in ("src/mobile", "src/overlay"):
            for path in sorted((ROOT / folder).glob("*.js")):
                self.script_bytes[path.relative_to(ROOT).as_posix()] = path.read_bytes()
        # 主题包发布输入预检（specs/theme-on-demand.md §13.2）：主题包源树与契约源入环——
        # preflight 的 committed/byte 环按存在文件核对，夹具带真实树（含 vendor 的 iife/LICENSE/SHA256SUMS）
        for folder in ("src/theme-engine", "src/theme-pack"):
            for path in sorted((ROOT / folder).rglob("*")):
                if path.is_file():
                    self.script_bytes[path.relative_to(ROOT).as_posix()] = path.read_bytes()
        for extra in ("src/theme-contract.cjs", "theme-trust.cjs"):
            if (ROOT / extra).is_file():
                self.script_bytes[extra] = (ROOT / extra).read_bytes()
        for name, content in self.script_bytes.items():
            destination = self.root / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(content)
        self.tool = load_module("integration_fixture_release_tool", self.root / "release_tool.py")
        self.helper = load_module("integration_fixture_release_unpack", self.root / "release_unpack.py")
        self.plugin_manifest = json.loads(self.source_bytes[self.tool.PREFIX + ".zcode-plugin/plugin.json"])
        self.version = self.plugin_manifest["version"]
        self.tag = "v" + self.version
        self.built = self.tool.build(self.root, REPOSITORY, self.base / "release", self.version)
        self.archive = Path(self.built["zip"])
        self.manifest = Path(self.built["manifest"])
        self.catalog = Path(self.built["catalog"])
        self.output = self.base / "unpacked"
        self.calls = []
        self.notes_file = self.base / "release-notes.md"
        # 字节落盘：Windows 文本模式会把 \n 写成 \r\n，破坏与发布计划的逐字比较。
        self.notes_file.write_bytes(
            "## 新增\n\n- 发布可独立安装的插件包，并校验下载完整性。\n".encode("utf-8"))

    @staticmethod
    def blob_oid(content):
        # 模拟 git 的 text=auto 清洗（CRLF→LF 归一化）后的 blob OID：preflight 比较
        # hash-object（工作区）与 rev-parse HEAD:path（已提交 blob），两端都用它。
        cleaned = content.replace(b"\r\n", b"\n")
        return hashlib.sha1(b"blob %d\x00%s" % (len(cleaned), cleaned)).hexdigest()

    def stub_run(self, root, *args, **kwargs):
        self.assertEqual(Path(root).resolve(), self.root)
        self.assertEqual(kwargs, {})
        self.calls.append(args)
        if args == ("git", "rev-parse", "--show-toplevel"):
            return (str(self.root) + "\n").encode()
        if args in (("git", "rev-parse", "--verify", "HEAD^{commit}"),
                    ("git", "rev-parse", "--verify", "refs/tags/" + self.tag + "^{commit}")):
            return (HEAD + "\n").encode()
        # 发布输入完整性（三轮 F02）会把分片枚举与目录追加进 pathspec：按前缀匹配，不锁路径清单
        if args[:4] == ("git", "status", "--porcelain", "--untracked-files=all") and args[4] == "--":
            return b""
        if len(args) == 4 and args[:3] == ("git", "hash-object", "--"):
            return (self.blob_oid((self.root / args[3]).read_bytes()) + "\n").encode()
        committed = {**self.script_bytes, **self.source_bytes,
                     # 红队二轮 F02：publish 在 verify() 前先核对根级 release_unpack.py 的已提交身份
                     "release_unpack.py": (ROOT / "release_unpack.py").read_bytes()}
        # R04：对象读取按「<任意提交>:<路径>」匹配——发布级固定 SHA 与旧 HEAD 字面量都接受
        if len(args) == 8 and args[:4] == ("git", "ls-tree", "-r", "--name-only") and args[5] == "--":
            return ("\n".join(sorted(name for name in committed
                                     if name.startswith(("src/", "scripts/")))) + "\n").encode()
        if len(args) == 3 and args[:2] == ("git", "rev-parse") and ":" in args[2]:
            return (self.blob_oid(committed[args[2].split(":", 1)[1]]) + "\n").encode()
        if len(args) == 4 and args[:3] == ("git", "cat-file", "blob") and ":" in args[3]:
            # HEAD 快照构建（三轮 §11）传「<sha>:<path>」：按第一个冒号切，不锁 HEAD 字面量
            return committed[args[3].split(":", 1)[1]]
        if args == ("git", "remote", "-v"):
            return ("origin https://github.com/" + REPOSITORY + ".git (fetch)\n").encode()
        # 主题包发布输入预检（specs/theme-on-demand.md §13）：preflight 经 run() 调被发布仓库自己的
        # theme_pkg.py release-inputs——与 gh 同款按桩裁决，夹具不执行仓内 python。
        if len(args) == 6 and args[1:4] == ("-B", "scripts/theme_pkg.py", "release-inputs") \
                and args[5] == str(self.root):
            return b"theme release inputs ok\n"
        if args == ("gh", "auth", "status", "--hostname", "github.com"):
            return b""
        if args[:2] == ("gh", "api"):
            self.assertIn("--method", args)
            self.assertEqual(args[args.index("--method") + 1], "GET")
            self.assertIn("--hostname", args)
            self.assertEqual(args[args.index("--hostname") + 1], "github.com")
            endpoint = args[2]
            if endpoint == "repos/" + REPOSITORY:
                value = {"full_name": REPOSITORY, "permissions": {"push": True}}
            elif endpoint == "repos/" + REPOSITORY + "/git/ref/tags/" + self.tag:
                value = {"object": {"type": "commit", "sha": HEAD}}
            elif endpoint == "repos/" + REPOSITORY + "/releases?per_page=100":
                self.assertIn("--paginate", args)
                self.assertIn("--slurp", args)
                value = [[]]
            else:
                self.fail("unexpected read endpoint: " + repr(args))
            return json.dumps(value).encode()
        self.fail("unexpected or mutating command: " + repr(args))

    def test_real_source_build_verify_unpack_and_derived_catalog_agree(self):
        self.assertEqual(self.helper.ALLOWED_FILES, frozenset(self.tool.NAMES))
        self.assertEqual(self.helper.REQUIRED_FILES, self.helper.ALLOWED_FILES)
        self.assertIn(self.tool.PREFIX + "release_unpack.py", self.source_bytes)
        self.assertNotIn("release_tool.py", self.source_bytes)
        self.assertFalse(any("skills/github-release/" in name or name.startswith(".zcode/")
                             for name in self.source_bytes))
        self.assertEqual(self.helper.MAX_ARCHIVE, self.tool.MAX_ASSET)
        self.assertEqual(self.helper.MAX_JSON, self.tool.MAX_MANIFEST)
        self.assertEqual(self.helper.MAX_FILE, self.tool.MAX_FILE)
        self.assertEqual(self.helper.MAX_TOTAL, self.tool.MAX_TOTAL)
        manifest = self.tool.verify(self.archive, self.manifest, REPOSITORY)
        payload = self.archive.read_bytes()
        self.assertEqual(manifest, {"schemaVersion": 1, "repository": REPOSITORY,
            "version": self.version, "tag": self.tag, "pluginId": self.helper.PLUGIN_ID,
            "asset": {"name": self.tool.zip_name(self.version), "size": len(payload),
                      "sha256": hashlib.sha256(payload).hexdigest()}})
        for key, path in (("zip", self.archive), ("manifest", self.manifest), ("catalog", self.catalog)):
            self.assertTrue(path.is_absolute())
            self.assertEqual(self.built[key], str(path.resolve()))
        with zipfile.ZipFile(self.archive) as archive:
            self.assertEqual(archive.namelist(), list(self.tool.NAMES))
            self.assertEqual({name: archive.read(name) for name in archive.namelist()}, self.source_bytes)
        result = self.helper.unpack(self.archive, self.manifest, REPOSITORY, self.version, self.output)
        self.assertEqual(result, {"ok": True, "marketplaceRoot": str(self.output.resolve()),
            "pluginRoot": str((self.output / "plugins" / self.tool.PLUGIN).resolve()), "version": self.version})
        files = {path.relative_to(self.output).as_posix(): path.read_bytes()
                 for path in self.output.rglob("*") if path.is_file()}
        directories = {path.relative_to(self.output).as_posix()
                       for path in self.output.rglob("*") if path.is_dir()}
        self.assertEqual(files, self.source_bytes)
        self.assertEqual(directories, self.helper.ALLOWED_DIRS)
        self.assertFalse(any(path.is_symlink() for path in self.output.rglob("*")))
        plugin_root = Path(result["pluginRoot"])
        for name in (".zcode-plugin/plugin.json", ".claude-plugin/plugin.json"):
            self.assertEqual(json.loads((plugin_root / name).read_bytes()), self.plugin_manifest)
        market = json.loads((self.output / "marketplace.json").read_bytes())
        self.assertEqual(market, json.loads(self.source_bytes["marketplace.json"]))
        self.assertEqual(market["plugins"][0]["version"], result["version"])
        self.assertEqual((self.output / market["plugins"][0]["source"]).resolve(), plugin_root)
        expected_catalog = copy.deepcopy(market)
        expected_catalog["plugins"][0]["source"] = {
            "source": "url", "type": "zip", "url": "https://github.com/" + REPOSITORY +
            "/releases/download/" + self.tag + "/" + self.archive.name,
            "sha256": manifest["asset"]["sha256"], "path": "plugins/" + self.tool.PLUGIN,
            "stripRoot": False}
        self.assertEqual(json.loads(self.catalog.read_bytes()), expected_catalog)
        self.assertEqual((self.root / "marketplace.json").read_bytes(), self.source_bytes["marketplace.json"])
        self.assertNotIn("marketplace-release.json", files)
        for name in self.tool.SYNC_FILES:
            self.assertEqual((self.root / name).read_bytes(), (plugin_root / name).read_bytes())
        self.assertEqual(self.calls, [])

    def test_theme_on_demand_zip_has_no_engine_and_declares_trust_root(self):
        # T26（specs/theme-on-demand.md §12）：主包 ZIP 无 theme-engine.js、信任根 theme-trust.cjs 在包内。
        self.assertNotIn("theme-engine.js", self.tool.SYNC_FILES)
        self.assertIn("theme-trust.cjs", self.tool.SYNC_FILES)
        self.assertNotIn(self.tool.PREFIX + "theme-engine.js", self.tool.NAMES)
        self.assertIn(self.tool.PREFIX + "theme-trust.cjs", self.tool.NAMES)
        with zipfile.ZipFile(self.archive) as archive:
            names = archive.namelist()
            overlay = archive.read(self.tool.PREFIX + "overlay.js")
        self.assertNotIn(self.tool.PREFIX + "theme-engine.js", names)
        self.assertIn(self.tool.PREFIX + "theme-trust.cjs", names)
        for marker in (b"RaxPixi", b"zuSnowCreateSimulation", b"raxCreateSnowTaleScene"):
            self.assertNotIn(marker, overlay)   # ZIP 里的 overlay 与真实仓库同字节（NAMES 白名单拷贝）

    def test_root_tool_uses_adjacent_real_helper_for_complete_release(self):
        script = self.root / "release_tool.py"
        adjacent_helper = script.with_name("release_unpack.py")
        self.assertEqual(adjacent_helper.read_bytes(), (ROOT / "release_unpack.py").read_bytes())
        root_tool = load_module("integration_fixture_root_release_tool", script)
        self.assertEqual(root_tool.verify(self.archive, self.manifest, REPOSITORY),
                         self.tool.verify(self.archive, self.manifest, REPOSITORY))
        self.assertFalse(any(path.name == "__pycache__" for path in self.root.rglob("*")))
        self.assertFalse(self.output.exists())
        self.assertEqual(self.calls, [])

    def test_tool_and_helper_share_strict_json_resource_and_ratio_validation(self):
        original_manifest = self.manifest.read_bytes()
        cases = ("invalid-json", "oversize-json", "missing-hook", "duplicate-json",
                 "manifest-types", "compression-ratio", "missing-runtime", "missing-runtime-helper")
        for case in cases:
            with self.subTest(case=case):
                data = self.source_bytes.copy()
                if case == "invalid-json":
                    data[self.tool.PREFIX + ".mcp.json"] = b"{bad"
                elif case == "oversize-json":
                    data[self.tool.PREFIX + ".mcp.json"] = b" " * self.helper.MAX_JSON + b"{}"
                elif case == "missing-hook":
                    data[self.tool.PREFIX + "hooks/hooks.json"] = json.dumps({
                        "hooks": {"args": ["${ZCODE_PLUGIN_ROOT}/missing.py"]}}).encode()
                elif case == "duplicate-json":
                    data["marketplace.json"] = data["marketplace.json"].replace(
                        b"{", b'{"name":"zusage-marketplace",', 1)
                elif case == "manifest-types":
                    for relative, value in ((".zcode-plugin/plugin.json", True),
                                            (".claude-plugin/plugin.json", 1)):
                        manifest = dict(self.plugin_manifest, enabled=value)
                        data[self.tool.PREFIX + relative] = json.dumps(manifest).encode()
                elif case == "compression-ratio":
                    data[self.tool.PREFIX + "README.md"] = b"0" * (2 * 1024 * 1024)
                else:
                    missing = "patch_install.py" if case == "missing-runtime" else "release_unpack.py"
                    del data[self.tool.PREFIX + missing]
                compression = zipfile.ZIP_DEFLATED if case == "compression-ratio" else zipfile.ZIP_STORED
                with zipfile.ZipFile(self.archive, "w", compression=compression) as archive:
                    for name in self.tool.NAMES:
                        if name in data:
                            archive.writestr(name, data[name])
                manifest = json.loads(original_manifest)
                payload = self.archive.read_bytes()
                manifest["asset"].update(size=len(payload), sha256=hashlib.sha256(payload).hexdigest())
                self.manifest.write_text(json.dumps(manifest), encoding="utf-8")
                with self.assertRaises(self.tool.ReleaseError):
                    self.tool.verify(self.archive, self.manifest, REPOSITORY)
                with self.assertRaises((ValueError, zipfile.BadZipFile)):
                    self.helper.unpack(self.archive, self.manifest, REPOSITORY, self.version, self.output)
                self.assertFalse(self.output.exists())
                self.assertEqual(self.calls, [])

    def test_shared_validator_never_executes_helpers_from_release_archive(self):
        data = self.source_bytes.copy()
        data[self.tool.PREFIX + "release_unpack.py"] = b'raise AssertionError("archive helper executed")\n'
        with zipfile.ZipFile(self.archive, "w", compression=zipfile.ZIP_STORED) as archive:
            for name in self.tool.NAMES:
                archive.writestr(name, data[name])
        manifest = json.loads(self.manifest.read_bytes())
        payload = self.archive.read_bytes()
        manifest["asset"].update(size=len(payload), sha256=hashlib.sha256(payload).hexdigest())
        self.manifest.write_text(json.dumps(manifest), encoding="utf-8")
        self.assertEqual(self.tool.verify(self.archive, self.manifest, REPOSITORY), manifest)
        self.helper.unpack(self.archive, self.manifest, REPOSITORY, self.version, self.output)
        self.assertEqual((self.output / self.tool.PREFIX / "release_unpack.py").read_bytes(),
                         data[self.tool.PREFIX + "release_unpack.py"])
        self.assertEqual(self.calls, [])

    def test_repeat_build_is_deterministic_and_excludes_local_state(self):
        plugin = self.root / self.tool.PREFIX
        for name in ("config.json", "usage.db", "runtime.lock", "__pycache__/private.pyc", ".git/config"):
            path = plugin / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"isolated local state must not ship")
        again = self.tool.build(self.root, REPOSITORY, self.base / "release-again", self.version)
        for key in ("zip", "manifest", "catalog"):
            self.assertEqual(Path(again[key]).read_bytes(), Path(self.built[key]).read_bytes())
        self.helper.unpack(Path(again["zip"]), Path(again["manifest"]),
                           REPOSITORY, self.version, self.output)
        self.assertEqual({path.relative_to(self.output).as_posix() for path in self.output.rglob("*")
                          if path.is_file()}, set(self.tool.NAMES))

    def test_clean_fixture_publish_is_read_only_except_userscripts_built_into_the_release_directory(self):
        before = {path.relative_to(self.base).as_posix(): path.read_bytes()
                  for path in self.base.rglob("*") if path.is_file()}
        with mock.patch.object(self.tool, "run", side_effect=self.stub_run):
            plan = self.tool.publish(self.root, REPOSITORY, self.archive, self.manifest, notes_file=self.notes_file)
        self.assertTrue(plan["dryRun"])
        self.assertEqual((plan["repository"], plan["tag"], plan["commit"]), (REPOSITORY, self.tag, HEAD))
        self.assertEqual((plan["zip"], plan["manifest"]), (str(self.archive), str(self.manifest)))
        self.assertEqual(plan["notesFile"], str(self.notes_file))
        self.assertEqual(plan["notes"], self.notes_file.read_text(encoding="utf-8"))
        self.assertEqual(plan["commands"][0][-2:], ["--notes-file", str(self.notes_file)])
        self.assertEqual([command[:3] for command in plan["commands"]],
                         [["gh", "release", "create"], ["gh", "release", "upload"],
                          ["gh", "release", "edit"]])
        self.assertIn("--draft", plan["commands"][0])
        self.assertIn("--verify-tag", plan["commands"][0])
        self.assertFalse(any("--force" in command or "--clobber" in command for command in plan["commands"]))
        self.assertTrue(any(call[:2] == ("gh", "api") for call in self.calls))
        self.assertFalse(any(call[:2] == ("gh", "release") for call in self.calls))
        # 预演唯一落盘的是现建的两份油猴脚本：在发布目录（ZIP 与清单旁），不进仓库、不进 ZIP
        userscripts = [self.base / "release" / name for name in self.tool.USCRIPT_NAMES]
        self.assertEqual([Path(path).resolve() for path in plan["userscripts"]], userscripts)
        upload = plan["commands"][1]
        self.assertEqual([Path(path).resolve() for path in upload[4:6]], [self.archive, self.manifest])
        self.assertEqual([Path(path).resolve() for path in upload[6:8]], userscripts)
        self.assertEqual(upload[8:], ["--repo", "github.com/" + REPOSITORY])
        base = "https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/"
        texts = []
        # 内嵌的桌面代码与同一发布源码现建的 desktop_bytes() 口径逐字节一致（Theme Engine 2.0 R15：
        # 油猴内嵌/注入排除 05-theme-* 的 mobile 口径）；全量 overlay.js 条目与分片的逐字节绑定
        # 由 preflight 的 products 循环负责，两条核对合起来仍钉死「内嵌字节可由已提交分片确定重建」。
        uscript_builder = self.tool._module_from_verified_source(
            self.root / "scripts" / "build_mobile_userscript.py", "integration_userscript_builder")
        mobile_overlay = uscript_builder.desktop_bytes(self.root / "src" / "overlay")
        for path, url in zip(userscripts, (base + "zusage-mobile.user.js", base + "zusage-mobile.debug.user.js")):
            text = path.read_text(encoding="utf-8")
            texts.append(text)
            header = dict(line.split(None, 3)[1:3] for line in text.partition("// ==/UserScript==")[0].splitlines()
                          if line.startswith("// @") and len(line.split(None, 3)) >= 3)
            self.assertEqual((header["@downloadURL"], header["@updateURL"]), (url, url))
            marker = "var OVERLAY_CODE = "
            desktop, _ = json.JSONDecoder().raw_decode(text[text.index(marker) + len(marker):])
            self.assertEqual(desktop.encode("utf-8"), mobile_overlay)
        self.assertNotEqual(texts[0], texts[1])
        after = {path.relative_to(self.base).as_posix(): path.read_bytes()
                 for path in self.base.rglob("*") if path.is_file()}
        built = [after.pop("release/" + name) for name in self.tool.USCRIPT_NAMES]
        self.assertEqual(after, before)
        self.assertEqual(built, [text.encode("utf-8") for text in texts])
        self.assertEqual(sorted(path.relative_to(self.root).as_posix() for path in self.root.rglob("*.user.js")), [])
        self.assertFalse((self.root / ".git").exists())
        self.assertEqual(list((self.base / "home").iterdir()), [])

    def test_publish_dry_run_verifies_and_preflights_same_owned_asset_snapshot(self):
        expected = {self.archive.name: self.archive.read_bytes(), self.manifest.name: self.manifest.read_bytes()}
        original_verify = self.tool.verify
        original_preflight = self.tool.preflight
        snapshots = []
        def checked_verify(asset, manifest, repo, root=None):
            snapshots.extend((asset, manifest))
            self.assertNotEqual(asset, self.archive)
            self.assertNotEqual(manifest, self.manifest)
            self.assertEqual(asset.parent, manifest.parent)
            self.assertEqual({path.name: path.read_bytes() for path in snapshots}, expected)
            return original_verify(asset, manifest, repo, root=root)
        def checked_preflight(root, repo, manifest, asset, head=None):
            self.assertEqual(asset, snapshots[0])
            self.assertEqual({path.name: path.read_bytes() for path in snapshots}, expected)
            return original_preflight(root, repo, manifest, asset, head)
        with mock.patch.object(self.tool, "verify", side_effect=checked_verify), \
                mock.patch.object(self.tool, "preflight", side_effect=checked_preflight), \
                mock.patch.object(self.tool, "run", side_effect=self.stub_run):
            plan = self.tool.publish(self.root, REPOSITORY, self.archive, self.manifest, notes_file=self.notes_file)
        self.assertTrue(plan["dryRun"])
        self.assertEqual(plan["commands"][1][4:6], [str(self.archive), str(self.manifest)])
        self.assertEqual(len(snapshots), 2)
        self.assertFalse(snapshots[0].parent.exists())
        self.assertEqual({self.archive.name: self.archive.read_bytes(),
                          self.manifest.name: self.manifest.read_bytes()}, expected)

    def test_dirty_fixture_preflight_stops_before_github_or_publish(self):
        def dirty_run(root, *args):
            if args[:2] == ("git", "status"):
                self.calls.append(args)
                return b"?? plugins/zcode-token-usage-statusbar/local-state.json\n"
            return self.stub_run(root, *args)

        with mock.patch.object(self.tool, "run", side_effect=dirty_run):
            with self.assertRaisesRegex(self.tool.ReleaseError, "dirty or untracked"):
                self.tool.publish(self.root, REPOSITORY, self.archive, self.manifest, notes_file=self.notes_file)
        self.assertTrue(self.calls)
        self.assertFalse(any(call[0] == "gh" for call in self.calls))
        self.assertFalse(self.output.exists())

    def test_explicit_publish_without_confirmation_stops_before_preflight(self):
        with mock.patch.object(self.tool, "run", side_effect=self.stub_run):
            with self.assertRaisesRegex(self.tool.ReleaseError, "--confirm"):
                self.tool.publish(self.root, REPOSITORY, self.archive, self.manifest, approved=True,
                                  notes_file=self.notes_file)
        # 红队二轮 F02 后 publish 在 verify 前会先做本地只读 git 器材核对：本用例钉的意图是
        # 「无确认不发生任何 gh 动作、不进 prelight」——gh 零调用、preflight 的 status 枚举零调用
        self.assertFalse(any(call[0] == "gh" for call in self.calls), self.calls)
        self.assertFalse(any(call[:4] == ("git", "status", "--porcelain", "--untracked-files=all")
                             for call in self.calls), self.calls)

    def test_built_asset_tamper_and_expected_source_mismatch_never_extract(self):
        with self.assertRaises(self.tool.ReleaseError):
            self.tool.verify(self.archive, self.manifest, "other/repository")
        with self.assertRaises(self.helper.UnpackError):
            self.helper.unpack(self.archive, self.manifest, "other/repository", self.version, self.output)
        with self.assertRaises(self.helper.UnpackError):
            self.helper.unpack(self.archive, self.manifest, REPOSITORY, "0.0.0", self.output)
        payload = bytearray(self.archive.read_bytes())
        payload[50] ^= 1
        self.archive.write_bytes(payload)
        with self.assertRaisesRegex(self.tool.ReleaseError, "hash"):
            self.tool.verify(self.archive, self.manifest, REPOSITORY)
        with self.assertRaisesRegex(self.helper.UnpackError, "sha256"):
            self.helper.unpack(self.archive, self.manifest, REPOSITORY, self.version, self.output)
        self.assertFalse(self.output.exists())
        self.assertEqual(self.calls, [])


class ReleaseSnapshotAdversarialTests(unittest.TestCase):
    """R04 §15 对抗测试：临时真 git 仓库夹具（真实源码、真实构建器、真实转换裁判）。
    A 组（test_a*）：完整性检查与快照验证之后的被动变化——工作树源码/构建器/验证器被改、
    分片被删、HEAD 前移、发布输入文件被替换——快照链不得翻转结果，发布照常完成；
    B 组（test_b*）：冻结 ZIP 条目错、裁判损坏、正式/Debug 油猴内嵌不一致、tag 变化——
    必须 fail-closed。外部命令只放行转换裁判的 node 与只读 git（含固定 SHA 的
    ls-tree/cat-file），gh 由进程内桩应答，网络被 socket 桩拦死。"""

    @classmethod
    def setUpClass(cls):
        cls._template_tmp = tempfile.TemporaryDirectory()
        tbase = Path(cls._template_tmp.name)
        troot = tbase / "repo"
        troot.mkdir()
        source_tool = load_module("adv_source_release_tool", ROOT / "release_tool.py")

        def copy(name, content):
            destination = troot / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(content)

        # 与 ReleaseIntegrationTests 同口径的显式白名单拷贝（真实源码，不拷仓库本地状态）
        for name in source_tool.NAMES:
            relative = name[len(source_tool.PREFIX):] if name.startswith(source_tool.PREFIX) else name
            source = ROOT / (relative if name.startswith(source_tool.PREFIX)
                             and relative in source_tool.SYNC_FILES else name)
            copy(name, source.read_bytes())
        for name in source_tool.SYNC_FILES:
            copy(name, (troot / source_tool.PREFIX / name).read_bytes())
        copy("release_tool.py", (ROOT / "release_tool.py").read_bytes())
        copy(".gitattributes", b"* text=auto\n")
        for name in ("scripts/build_overlay.py", "scripts/build_mobile_userscript.py",
                     "scripts/js_strip_comments.py", "scripts/repo_identity.py",
                     "scripts/verify_js_transform.py",
                     "scripts/verify_js_transform.cjs", "scripts/build_quota.py",
                     "scripts/build_puller.py", "scripts/build_sysmon.py",
                     "scripts/build_pet.py", "scripts/build_market.py"):
            copy(name, (ROOT / name).read_bytes())
        # 主题包发布输入预检的裁决器位置（specs/theme-on-demand.md §13）放替身：夹具不带主题源与信任根
        copy("scripts/theme_pkg.py", (ROOT / "tests" / "fixtures" / "theme-pkg" / "theme-pkg-preflight-stub.py").read_bytes())
        for path in sorted((ROOT / "scripts" / "vendor").rglob("*")):
            if path.is_file():
                copy(path.relative_to(ROOT).as_posix(), path.read_bytes())
        for folder in ("src/theme-engine", "src/theme-pack"):   # 主题包源树入环（含 vendor）
            for path in sorted((ROOT / folder).rglob("*")):
                if path.is_file():
                    copy(path.relative_to(ROOT).as_posix(), path.read_bytes())
        for extra in ("src/theme-contract.cjs", "theme-trust.cjs"):
            if (ROOT / extra).is_file():
                copy(extra, (ROOT / extra).read_bytes())
        for folder in ("src/quota", "src/puller", "src/sysmon", "src/pet", "src/market"):
            for path in sorted((ROOT / folder).rglob("*")):
                if path.is_file():
                    copy(path.relative_to(ROOT).as_posix(), path.read_bytes())
        for folder in ("src/mobile", "src/overlay"):
            for path in sorted((ROOT / folder).glob("*.js")):
                copy(path.relative_to(ROOT).as_posix(), path.read_bytes())
        cls.version = json.loads((troot / source_tool.PREFIX / ".zcode-plugin/plugin.json")
                                 .read_text(encoding="utf-8"))["version"]
        cls.tag = "v" + cls.version

        def tgit(*args):
            return subprocess.check_output(["git", *args], cwd=troot, stderr=subprocess.PIPE).decode()

        tgit("init", "--quiet")
        tgit("config", "user.name", "Adversarial Fixture")
        tgit("config", "user.email", "adversarial@example.invalid")
        tgit("config", "core.autocrlf", "false")
        tgit("add", ".")
        tgit("commit", "--quiet", "-m", "fixture")
        tgit("tag", cls.tag)
        tgit("remote", "add", "origin", "https://github.com/" + REPOSITORY + ".git")
        cls._template_base = tbase
        cls._head = tgit("rev-parse", "HEAD").strip()

    @classmethod
    def tearDownClass(cls):
        cls._template_tmp.cleanup()

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        shutil.copytree(self._template_base, self.base, symlinks=True, dirs_exist_ok=True)
        self.root = self.base / "repo"
        self.head = self._head
        self.calls = []
        self.notes_file = self.base / "notes.md"
        self.notes_file.write_bytes("## 新增\n\n- R04 对抗夹具验证发布链固定候选来源。\n".encode("utf-8"))
        self.tool = load_module("adv_release_tool", ROOT / "release_tool.py")
        built = self.tool.build(self.root, REPOSITORY, self.base / "release", self.version)
        self.archive = Path(built["zip"])
        self.manifest = Path(built["manifest"])
        node_path = real_node() or ""
        allowed_git = {"rev-parse", "status", "hash-object", "cat-file", "ls-tree", "remote"}

        def guarded_popen(args, *rest, **kwargs):
            git_ro = args and args[0] == "git" and args[1] in allowed_git and "-w" not in args[1:]
            if not (git_ro or (args and node_path and str(args[0]) == node_path)):
                raise AssertionError("external command forbidden: " + repr(args[:3]))
            return REAL_POPEN(args, *rest, **kwargs)

        for patcher in (
                mock.patch.object(sys, "dont_write_bytecode", True),
                mock.patch.object(tempfile, "tempdir", str(self.base)),
                mock.patch.dict(os.environ, {"TMPDIR": str(self.base)}),
                mock.patch.object(subprocess, "Popen", side_effect=guarded_popen),
                mock.patch.object(socket, "socket", side_effect=AssertionError("network forbidden")),
                mock.patch.object(socket, "create_connection", side_effect=AssertionError("network forbidden"))):
            patcher.start()
            self.addCleanup(patcher.stop)

    def git(self, *args):
        """对抗性变更专用（add/commit/tag）：绕开只读门用真实 Popen 执行。"""
        with mock.patch.object(subprocess, "Popen", REAL_POPEN):
            return subprocess.check_output(["git", *args], cwd=self.root, stderr=subprocess.PIPE).decode()

    def gh_stub(self, *args):
        self.calls.append(args)
        if args[1:3] == ("auth", "status"):
            return b""
        endpoint = args[2]
        if endpoint == "repos/" + REPOSITORY:
            return json.dumps({"full_name": REPOSITORY, "permissions": {"push": True}}).encode()
        if endpoint.endswith("/git/ref/tags/" + self.tag):
            return json.dumps({"object": {"type": "commit", "sha": self.head}}).encode()
        if "/releases?" in endpoint:
            return json.dumps([[]]).encode()
        self.fail("unexpected gh endpoint: " + repr(args))

    def publish_adversarial(self, mutate=None, marker=("git", "remote", "-v")):
        """跑一次 dry-run publish；marker 命令出现时（快照验证完成之后、远端资格检查之前）
        触发一次 mutate 对抗变更。"""
        fired = []
        real_run = self.tool.run

        def wrapped_run(root, *args):
            if args[:1] == ("gh",):
                return self.gh_stub(*args)
            if args[1:4] == ("-B", "scripts/theme_pkg.py", "release-inputs"):
                # 主题包发布输入预检走桩：对抗夹具不执行仓内 python（specs/theme-on-demand.md §13）
                self.calls.append(args)
                return b"theme release inputs ok\n"
            if mutate is not None and not fired and tuple(args) == tuple(marker):
                fired.append(args)
                mutate()
            return real_run(root, *args)

        with mock.patch.object(self.tool, "run", side_effect=wrapped_run):
            return self.tool.publish(self.root, REPOSITORY, self.archive, self.manifest,
                                     notes_file=self.notes_file)

    def assert_released(self, plan):
        self.assertTrue(plan["dryRun"])
        self.assertEqual(plan["commit"], self.head, "计划钉在发布级固定提交上")
        self.assertFalse(any(call[:2] == ("gh", "release") for call in self.calls))
        for name in self.tool.USCRIPT_NAMES:
            self.assertTrue((self.base / "release" / name).is_file(), name)

    def first_shard(self, folder, suffix):
        return sorted((self.root / folder).glob("*" + suffix))[0]

    # ---- A 组：验证之后的被动变化，快照链照常完成 ----

    def test_a1_worktree_shard_changed_after_verification_does_not_flip_the_release(self):
        shard = self.first_shard("src/quota", ".cjs")
        plan = self.publish_adversarial(mutate=lambda: shard.write_bytes(shard.read_bytes() + b"\nvar tampered = 1;\n"))
        self.assert_released(plan)

    def test_a2_worktree_builder_changed_after_verification_does_not_flip_the_release(self):
        builder = self.root / "scripts" / "build_quota.py"
        plan = self.publish_adversarial(mutate=lambda: builder.write_bytes(builder.read_bytes() + b"\n# tampered\n"))
        self.assert_released(plan)

    def test_a3_worktree_judge_changed_after_verification_does_not_flip_the_release(self):
        judge = self.root / "scripts" / "verify_js_transform.cjs"
        plan = self.publish_adversarial(mutate=lambda: judge.write_bytes(b"process.exit(1);\n"))
        self.assert_released(plan)

    def test_a4_head_advance_after_verification_is_ignored_by_the_pinned_chain(self):
        def advance():
            self.git("commit", "--allow-empty", "--quiet", "-m", "concurrent commit")
        plan = self.publish_adversarial(mutate=advance)
        self.assert_released(plan)
        self.assertNotEqual(self.git("rev-parse", "HEAD").strip(), self.head)
        self.assertEqual(plan["commit"], self.head, "构建与计划全部钉在解析时的提交上")

    def test_a5_worktree_shard_deleted_after_verification_does_not_flip_the_release(self):
        shard = self.first_shard("src/sysmon", ".cjs")
        plan = self.publish_adversarial(mutate=lambda: shard.unlink())
        self.assert_released(plan)

    def test_a6_release_inputs_replaced_after_verification_do_not_reach_the_plan(self):
        def replace_inputs():
            self.archive.write_bytes(b"corrupted after verification")
            self.manifest.write_text("{}")
        plan = self.publish_adversarial(mutate=replace_inputs)
        self.assert_released(plan)
        self.assertEqual(plan["tag"], self.tag, "身份来自校验过的自有快照，而非被替换的输入")

    # ---- B 组：被动之外的变化，必须 fail-closed ----

    def _commit_worktree(self):
        self.git("add", "-A")
        self.git("commit", "--quiet", "-m", "adversarial state")

    def test_b1_frozen_zip_entry_drift_from_committed_shards_is_rejected(self):
        # 工作树、HEAD、ZIP 三方一致的「产物字节」被动过：快照上按分片现建的候选
        # 与冻结 ZIP 条目逐字节比对必须变红（产物级绑定，不只 overlay）。
        for name in ("quota-client.cjs", self.tool.PREFIX + "quota-client.cjs"):
            path = self.root / name
            path.write_bytes(path.read_bytes() + b"\nvar drifted = 1;\n")
        self._commit_worktree()
        built = self.tool.build(self.root, REPOSITORY, self.base / "release-b1", self.version)
        self.archive, self.manifest = Path(built["zip"]), Path(built["manifest"])
        with self.assertRaisesRegex(self.tool.ReleaseError, "does not match the assembled shards"):
            self.publish_adversarial()
        self.assertFalse(any(call[0] == "gh" for call in self.calls))

    def test_b2_broken_committed_judge_fails_closed(self):
        # 提交进 HEAD 的损坏裁判（快照物化后真实运行）：验证失败必须阻断发布，
        # 不得视为验证通过。
        (self.root / "scripts" / "verify_js_transform.cjs").write_bytes(
            b'process.stderr.write("boom"); process.exit(1);\n')
        self._commit_worktree()
        with self.assertRaisesRegex(self.tool.ReleaseError, "transform verification failed"):
            self.publish_adversarial()
        self.assertFalse(any(call[0] == "gh" for call in self.calls))

    def test_b3_debug_userscript_embeds_drifted_overlay_is_rejected(self):
        # 提交进 HEAD 的构建器改动：仅调试版内嵌的 overlay 字面量混入一个空格——
        # 正式/Debug 内嵌一致性核对（acorn 解码 vs 冻结 ZIP 条目）必须 fail-closed。
        injection = '''

def build(root=ROOT):
    root = Path(root)
    common = assemble(root / "src" / "mobile", root / "src" / "overlay")
    debug_src = finalize(common, True)
    marker = "var OVERLAY_CODE = "
    i = debug_src.index(marker)
    j = debug_src.index('";', i)
    debug_src = debug_src[:j] + " " + debug_src[j:]
    return [(RELEASE_NAME, finalize(common, False).encode("utf-8")),
            (DEBUG_NAME, debug_src.encode("utf-8"))]
'''
        builder = self.root / "scripts" / "build_mobile_userscript.py"
        # 按字节写：write_text 在 Windows 上把 \n 写成 \r\n，提交后工作树与 HEAD 的行尾门先于本例要验的
        # 内嵌一致性门触发（每日巡检 2026-12-17）
        builder.write_bytes((builder.read_text(encoding="utf-8") + injection).encode("utf-8"))
        self._commit_worktree()
        with self.assertRaisesRegex(self.tool.ReleaseError, "userscript embed verification failed"):
            self.publish_adversarial()
        self.assertFalse(any(call[0] == "gh" for call in self.calls))

    def test_b4_tag_retargeted_mid_publish_is_rejected(self):
        def retarget():
            self.git("commit", "--allow-empty", "--quiet", "-m", "move")
            self.git("tag", "-f", self.tag, "HEAD")
        with self.assertRaisesRegex(self.tool.ReleaseError, "local tag does not point to HEAD"):
            self.publish_adversarial(mutate=retarget)
        self.assertFalse(any(call[0] == "gh" for call in self.calls))


class ThemeOnDemandReleaseBoundaryTests(unittest.TestCase):
    """T32（specs/theme-on-demand.md §12）：主题包发布面与插件更新面互不越界——
    插件更新器只认 vX.Y.Z 稳定标签（themes-catalog／themes-objects 这类主题标签一律忽略），
    主题包构建链不写插件身份文件与主包产物。"""

    @staticmethod
    def _stable_pattern():
        source = (ROOT / "plugin-release.cjs").read_text(encoding="utf-8")
        match = re.search(r"const STABLE = /(.+?)/;", source)
        assert match, "plugin-release.cjs 缺 const STABLE 版本门"
        return match.group(1)

    def test_updater_stable_gate_ignores_theme_release_tags(self):
        # 与 plugin-release.cjs 的 tag_name 派生同款：剥掉前导 v 后必须整体命中 STABLE，
        # 否则该 Release 不是插件版本（主题目录／对象标签走独立下载通道，不进更新列表）。
        pattern = self._stable_pattern()

        def accepts(tag):
            version = tag[1:] if tag.startswith("v") else ""
            return re.fullmatch(pattern, version) is not None

        for tag in ("v1.2.3", "v1.0.34"):
            self.assertTrue(accepts(tag), tag)
        for tag in ("themes-catalog/1.0.0", "themes-catalog", "vthemes-catalog-1.0.0",
                    "themes-objects/3f79bb7b435b05321651daefd374cdc681dc06fa",
                    "themes-catalog-v1.0.0", "v1.2.3-themes", "theme-pkg/v1.2.3"):
            self.assertFalse(accepts(tag), tag)
        source = (ROOT / "plugin-release.cjs").read_text(encoding="utf-8")
        self.assertEqual(source.count("const STABLE = "), 1, "版本门只有一处，主题标签不得另开通道")

    def test_theme_package_tool_does_not_touch_plugin_identity_or_zip(self):
        # 主题包构建／检查只写 dist/theme（不入库、不进主包）：插件身份（两份 plugin.json、
        # marketplace.json）与主包产物（根与插件副本 overlay.js、plugins/ 全树）字节不变、零新增文件。
        identity = ("marketplace.json",
                    "plugins/zcode-token-usage-statusbar/.zcode-plugin/plugin.json",
                    "plugins/zcode-token-usage-statusbar/.claude-plugin/plugin.json",
                    "overlay.js", "plugins/zcode-token-usage-statusbar/overlay.js")
        plugin_root = ROOT / "plugins" / "zcode-token-usage-statusbar"

        def plugin_tree():
            return {path.relative_to(plugin_root).as_posix(): path.read_bytes()
                    for path in plugin_root.rglob("*") if path.is_file()}

        tree_before = plugin_tree()
        identity_before = {rel: (ROOT / rel).read_bytes() for rel in identity}
        # 真仓库上跑真裁决器：check（开发期口径）与 release-inputs 都必须绿——仓库内信任根自 2026-12-17
        # 起是生产值（规格 §4.3），退回占位／测试态时这条红。「占位／测试信任根必被拒」由
        # tests/test_theme_pkg.py 的 TestReleaseInputs 在夹具根上钉。
        steps = [["check", "--root", "."]]
        if real_node() is not None:   # 生产信任根是 JS 字面量，release-inputs 的解析兜底要 node；没有 node 的机器把 check 与身份断言跑到
            steps.append(["release-inputs", "--root", "."])
        for args in steps:
            expected = 0
            result = subprocess.run([sys.executable, "-B", "scripts/theme_pkg.py", *args],
                                    cwd=ROOT, capture_output=True)
            # 子进程写管道用区域代码页（中文 Windows 是 GBK）：按 UTF-8 解只剩一串替换符，裁决器的「哪一项不通过」读不出来
            child_out = (result.stdout + result.stderr).decode(locale.getpreferredencoding(False), errors="replace")
            self.assertEqual(result.returncode, expected,
                             "theme_pkg {} 退出 {}（预期 {}）: {}".format(
                                 args[0], result.returncode, expected, child_out[-600:]))
        self.assertEqual(plugin_tree(), tree_before, "主题包工具不得写 plugins/ 生成物副本")
        self.assertEqual({rel: (ROOT / rel).read_bytes() for rel in identity}, identity_before,
                         "主题包工具不得改插件版本与主包产物")


if __name__ == "__main__":
    unittest.main()
