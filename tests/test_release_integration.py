# -*- coding: utf-8 -*-
"""Build and unpack real repository sources without Git, network or installed runtime access."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import shutil
import sys
import tempfile
import unittest
from unittest import mock
import zipfile

ROOT = Path(__file__).resolve().parents[1]
REPOSITORY = "release-fixture/zcode-token-usage-statusbar"
HEAD = "0123456789abcdef0123456789abcdef01234567"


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
        node_dir = os.path.dirname(shutil.which("node") or "")
        real_popen = subprocess.Popen

        def guarded_popen(args, *rest, **kwargs):
            # 只放行裁判的 node 与只读的 git cat-file（HEAD 快照构建用，本地对象库、无网络）
            git_ro = args and args[0] == "git" and args[1:3] == ["cat-file", "blob"]
            if not (args and git_ro or (args and node_dir and str(args[0]) == shutil.which("node"))):
                raise AssertionError("external command forbidden")
            return real_popen(args, *rest, **kwargs)

        for patcher in (
                mock.patch.object(sys, "dont_write_bytecode", True),
                mock.patch.object(tempfile, "tempdir", str(self.base)),
                mock.patch.dict(os.environ, {"HOME": str(home), "USERPROFILE": str(home),
                    "XDG_CONFIG_HOME": str(home), "XDG_CACHE_HOME": str(home),
                    "TMPDIR": str(self.base), "PYTHONDONTWRITEBYTECODE": "1",
                    "PATH": node_dir}, clear=True),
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
        # 油猴脚本不入库、publish 时按发布源码现建：夹具带真实构建输入
        # （两个构建脚本、mobile 分片与桌面分片），它们不进 ZIP，所以不并入 source_bytes。
        self.script_bytes = {}
        self.script_bytes[".gitattributes"] = b"* text=auto\n"
        for name in ("scripts/build_overlay.py", "scripts/build_mobile_userscript.py",
                     "scripts/js_strip_comments.py",
                     # preflight 的独立转换验证（fail-closed）要求六产物构建链与裁判全套在场
                     "scripts/verify_js_transform.py", "scripts/verify_js_transform.cjs"):
            self.script_bytes[name] = (ROOT / name).read_bytes()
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
        committed = {**self.script_bytes, **self.source_bytes}
        if len(args) == 3 and args[:2] == ("git", "rev-parse") and args[2].startswith("HEAD:"):
            return (self.blob_oid(committed[args[2][len("HEAD:"):]]) + "\n").encode()
        if len(args) == 4 and args[:3] == ("git", "cat-file", "blob") and ":" in args[3]:
            # HEAD 快照构建（三轮 §11）传「<sha>:<path>」：按第一个冒号切，不锁 HEAD 字面量
            return committed[args[3].split(":", 1)[1]]
        if args == ("git", "remote", "-v"):
            return ("origin https://github.com/" + REPOSITORY + ".git (fetch)\n").encode()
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
        for path, url in zip(userscripts, (base + "zusage-mobile.user.js", base + "zusage-mobile.debug.user.js")):
            text = path.read_text(encoding="utf-8")
            texts.append(text)
            header = dict(line.split(None, 3)[1:3] for line in text.partition("// ==/UserScript==")[0].splitlines()
                          if line.startswith("// @") and len(line.split(None, 3)) >= 3)
            self.assertEqual((header["@downloadURL"], header["@updateURL"]), (url, url))
            marker = "var OVERLAY_CODE = "
            desktop, _ = json.JSONDecoder().raw_decode(text[text.index(marker) + len(marker):])
            # 内嵌的桌面代码与同一次发布里 ZIP 的 overlay.js 逐字节一致
            self.assertEqual(desktop.encode("utf-8"), self.source_bytes[self.tool.PREFIX + "overlay.js"])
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
        def checked_verify(asset, manifest, repo):
            snapshots.extend((asset, manifest))
            self.assertNotEqual(asset, self.archive)
            self.assertNotEqual(manifest, self.manifest)
            self.assertEqual(asset.parent, manifest.parent)
            self.assertEqual({path.name: path.read_bytes() for path in snapshots}, expected)
            return original_verify(asset, manifest, repo)
        def checked_preflight(root, repo, manifest, asset):
            self.assertEqual(asset, snapshots[0])
            self.assertEqual({path.name: path.read_bytes() for path in snapshots}, expected)
            return original_preflight(root, repo, manifest, asset)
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
        self.assertEqual(self.calls, [])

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


if __name__ == "__main__":
    unittest.main()
