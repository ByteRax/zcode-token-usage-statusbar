# -*- coding: utf-8 -*-
import base64
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import warnings
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import symlink_support  # noqa: E402
spec = importlib.util.spec_from_file_location("release_tool_test", ROOT / "release_tool.py")
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
REPO = "ByteRax/zcode-token-usage-statusbar"

# An executable gh stub; all GitHub calls below are isolated and have no network access.
GH_STUB = r'''#!/usr/bin/env python3
import base64, json, os, pathlib, sys
root = pathlib.Path(os.environ["STUB_ROOT"])
args = sys.argv[1:]
with (root / "gh.log").open("a") as log:
    log.write(json.dumps(args) + "\n")
mode = os.environ.get("STUB_MODE", "ok")
state_path = root / "gh-state.json"
state = json.loads(state_path.read_text()) if state_path.exists() else {}
def emit(value):
    print(json.dumps(value))
def release(draft):
    body = state.get("body")
    if mode == "baddraftbody" and draft or mode == "badfinalbody" and not draft:
        body = "Unreviewed release notes"
    elif mode == "missingdraftbody" and draft or mode == "missingfinalbody" and not draft:
        body = None
    elif mode == "normalizedbody" and isinstance(body, str):
        body = body.replace("\r\n", "\n").rstrip() + "\r\n \t"
    elif mode == "leadingbody" and draft:
        body = " " + body
    elif mode == "linewhitespacebody" and draft:
        body = body.replace("\r\n", " \r\n")
    return {"draft": draft, "prerelease": False, "tag_name": "v1.2.3", "body": body,
            "assets": state.get("assets", [])}
if args[:2] == ["auth", "status"]:
    sys.exit(1 if mode == "noauth" else 0)
if args[0] == "api":
    endpoint = args[1]
    if "/releases/assets/" in endpoint:
        asset_id = int(endpoint.rsplit("/", 1)[1])
        data = pathlib.Path(state["paths"][str(asset_id)]).read_bytes()
        sys.stdout.buffer.write(b"tampered" if mode == "badhash" else data)
    elif endpoint.endswith("/releases/tags/v1.2.3"):
        emit(release(state.get("draft", True)))
    elif "/git/ref/tags/" in endpoint:
        head = (root / "head").read_text().strip()
        emit({"object": {"type": "commit", "sha": "0" * 40 if mode == "badtag" else head}})
    elif endpoint.endswith("/commits/v1.2.3"):
        emit({"sha": (root / "head").read_text().strip()})
    elif "/releases?" in endpoint:
        emit([[release(state["draft"])]] if "draft" in state else
             [[{"tag_name": "v1.2.3", "draft": True}]] if mode == "exists" else [[]])
    elif "/contents/marketplace.json" in endpoint:
        if mode == "badchannel":
            sys.exit(1)
        raw = json.dumps({"plugins": [{"version": state.get("channelVersion", "1.2.3")}]})
        if mode == "badb64":
            content = "!!!not base64!!!"
        else:
            if mode == "badjson":
                raw = "{not json"
            elif mode == "noplugins":
                raw = json.dumps({"unexpected": []})
            elif mode == "emptyplugins":
                raw = json.dumps({"plugins": []})
            elif mode == "pluginsint":
                raw = json.dumps({"plugins": 5})
            content = base64.b64encode(raw.encode()).decode()
        emit({"encoding": "base64", "content": content})
    else:
        emit({"full_name": "ByteRax/zcode-token-usage-statusbar", "permissions": {"push": mode != "readonly"}})
elif args[:2] == ["release", "create"]:
    state["draft"] = True
    state["body"] = pathlib.Path(args[args.index("--notes-file") + 1]).read_bytes().decode("utf-8")
elif args[:2] == ["release", "upload"]:
    server = root / "gh-assets"
    server.mkdir(exist_ok=True)
    state["paths"] = {}
    state["assets"] = []
    for i, p in enumerate(args[3:args.index("--repo")], 1):
        data = pathlib.Path(p).read_bytes()
        stored = server / str(i)
        stored.write_bytes(data)
        state["paths"][str(i)] = str(stored)
        state["assets"].append({"id": i, "name": pathlib.Path(p).name,
                                "size": len(data), "state": "uploaded"})
elif args[:2] == ["release", "edit"]:
    state["draft"] = mode == "badpublish"
else:
    sys.exit("unexpected gh command: " + repr(args))
state_path.write_text(json.dumps(state))
'''


class ReleaseToolTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._template_tmp = tempfile.TemporaryDirectory()
        tbase = Path(cls._template_tmp.name)
        troot = tbase / "repo"
        troot.mkdir()
        for name in tool.NAMES:
            path = troot / name
            path.parent.mkdir(parents=True, exist_ok=True)
            source = ROOT / name
            # JSON 配置与 release_unpack.py 读真实源码（供 identities/referenced_resources 校验）；
            # 其余代码与文档使用轻量多行 LF 夹具，避免 59 个用例反复拷贝与解压 1.1MB overlay.js。
            if name.endswith(".json") or name.endswith("release_unpack.py"):
                content = source.read_bytes().replace(b"\r\n", b"\n") if source.is_file() else b"// fixture source\n"
            else:
                content = f"// fixture {name}\nline 2\n".encode("utf-8")
            path.write_bytes(content)
        helper = (ROOT / "release_unpack.py").read_bytes().replace(b"\r\n", b"\n")
        (troot / tool.PREFIX / "release_unpack.py").write_bytes(helper)
        manifest = {"name": tool.PLUGIN, "version": "1.2.3", "commands": "commands", "skills": "skills",
                    "packageLayout": {"schemaVersion": 1, "files": list(tool.NAMES)}}
        for name in (".zcode-plugin/plugin.json", ".claude-plugin/plugin.json"):
            (troot / tool.PREFIX / name).write_text(json.dumps(manifest))
        # icon 与线上 plugin-releases 清单同形（jsDelivr GitHub 路径）：channel_commit 的
        # R2 对账要求清单带 icon 并按渠道核对，夹具不能再是无 icon 的最小形。
        market = {"name": "zusage-marketplace", "plugins": [{"name": tool.PLUGIN, "version": "1.2.3",
                  "source": "./plugins/" + tool.PLUGIN,
                  "icon": f"https://cdn.jsdelivr.net/gh/{REPO}@main/docs/promo/icon.webp"}]}
        (troot / "marketplace.json").write_text(json.dumps(market))
        for name in tool.SYNC_FILES:
            (troot / name).write_bytes((troot / tool.PREFIX / name).read_bytes())
        # preflight 的字节环含 .gitattributes（红队二轮 F4）：夹具放一份与真实仓库同形的配置
        (troot / ".gitattributes").write_bytes(b"* text=auto\n")
        script = (ROOT / "release_tool.py").read_bytes()
        (troot / "release_tool.py").write_bytes(script)
        (troot / "sync_plugin.py").write_text("# fixture\n")
        # 油猴脚本不入库、publish 时现建：夹具带真实构建脚本与 mobile 分片，桌面分片用一份最小夹具，
        # 免得每个用例都拼接并转义 1.1MB 的 overlay。preflight 的独立转换验证 fail-closed（2026-12-15
        # 审查），所以六个拼接产物的构建脚本、去注释器与 vendored acorn 裁判都必须在夹具里。
        for name in ("build_overlay.py", "build_mobile_userscript.py", "build_quota.py",
                     "build_puller.py", "build_sysmon.py", "build_pet.py", "build_market.py",
                     "js_strip_comments.py", "repo_identity.py",
                     "verify_js_transform.py", "verify_js_transform.cjs"):
            (troot / "scripts").mkdir(exist_ok=True)
            (troot / "scripts" / name).write_bytes((ROOT / "scripts" / name).read_bytes())
        shutil.copytree(ROOT / "scripts" / "vendor", troot / "scripts" / "vendor")
        shutil.copytree(ROOT / "src" / "mobile", troot / "src" / "mobile")
        # 主题包发布输入预检（specs/theme-on-demand.md §13）：夹具携带 theme_pkg.py 替身——真裁决器
        # 要主题源与严格信任根，临时最小仓库里必红；替身退出 0 只为让发布流程用例跑通。
        # 信任根 theme-trust.cjs 经 SYNC_FILES 白名单拷贝进夹具，preflight 的器材核对得绿；
        # 「裁决器非零即拦发布」由 test_preflight_blocks_when_theme_release_inputs_fail 钉住。
        (troot / "scripts" / "theme_pkg.py").write_bytes((ROOT / "tests" / "fixtures" / "theme-pkg" / "theme-pkg-preflight-stub.py").read_bytes())
        (troot / "src" / "overlay").mkdir(parents=True)
        (troot / "src" / "overlay" / "00-boot.js").write_bytes(b"(() => { window.exact = 'fixture'; })();\n")
        # 其余五个拼接产物的最小分片：转换验证逐一拼这些分片并跑裁判（单分片夹具不再受
        # 「分片数不足就不去注释」的隐式策略影响——该策略已退役，见 build_*.py 的 strip_comments）
        for name, shard in (("quota", "00-quota.cjs"), ("puller", "00-puller.cjs"),
                            ("sysmon", "00-sysmon.cjs"), ("pet", "00-pet.cjs")):
            (troot / "src" / name).mkdir(parents=True)
            (troot / "src" / name / shard).write_bytes(b"var fixtureValue = 1; // c\n")
        (troot / "src" / "market" / "core").mkdir(parents=True)
        (troot / "src" / "market" / "core" / "00-core.cjs").write_bytes(b"var marketFixture = 1; // c\n")

        # 六个拼接产物的夹具正文＝各自分片「生产口径现建」的结果：preflight 的产物级绑定
        # （2026-12-15 二轮审查 F2）要求仓库产物逐字节等于同一转换的现建输出。
        def fx_build(builder_name, src_dir):
            spec = importlib.util.spec_from_file_location("fx_" + builder_name, troot / "scripts" / builder_name)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod.assemble_bytes(src_dir)[0]

        for product, builder_name, src_rel in (
                ("quota-client.cjs", "build_quota.py", "src/quota"),
                ("model-puller.cjs", "build_puller.py", "src/puller"),
                ("sysmon-client.cjs", "build_sysmon.py", "src/sysmon"),
                ("pet-library.cjs", "build_pet.py", "src/pet")):
            data = fx_build(builder_name, troot / src_rel)
            (troot / product).write_bytes(data)
            (troot / tool.PREFIX / product).write_bytes(data)
        (troot / tool.PREFIX / "market-engine.cjs").write_bytes(fx_build("build_market.py", troot))
        # 预检要求 overlay.js 等于分片拼接结果（分片已提交但漏同步会让油猴脚本内嵌的 overlay 与 ZIP 不一致）：
        # 夹具的两份 overlay.js（根与插件副本）写成同一份最小分片的内容
        for name in ("overlay.js", tool.PREFIX + "overlay.js"):
            (troot / name).write_bytes((troot / "src" / "overlay" / "00-boot.js").read_bytes())
        def tgit(*args):
            return subprocess.check_output(["git", *args], cwd=troot, stderr=subprocess.PIPE).decode()
        tgit("init", "--quiet")
        tgit("config", "user.name", "Release Fixture")
        tgit("config", "user.email", "fixture@example.invalid")
        # 关闭行尾转换：系统级 autocrlf=true（Git for Windows 默认装法）会让测试体里的
        # git checkout -- 把归一成 LF 的文件恢复成 CRLF，误报 runtime copy drift。
        # core.eol 也要钉成 lf：夹具 .gitattributes 是 `* text=auto`，core.eol 缺省 native 在 Windows 上
        # 让 checkout 照样写出 CRLF——core.autocrlf=false 管不到属性已判为文本的文件（每日巡检 2026-12-17）。
        tgit("config", "core.autocrlf", "false")
        tgit("config", "core.eol", "lf")
        tgit("add", ".")
        tgit("commit", "--quiet", "-m", "fixture")
        tgit("tag", "v1.2.3")
        tgit("remote", "add", "origin", "https://github.com/xhwxt/zcode-token-usage-statusbar.git")
        tgit("remote", "add", "writable", "git@github.com:" + REPO + ".git")
        (tbase / "head").write_text(tgit("rev-parse", "HEAD").strip())
        bin_dir = tbase / "bin"
        bin_dir.mkdir()
        gh = bin_dir / "gh"
        gh.write_text(GH_STUB)
        gh.chmod(0o755)
        built = tool.build(troot, REPO, tbase / "out")
        cls._template_base = tbase
        cls._asset_name = Path(built["zip"]).name
        cls._manifest_name = Path(built["manifest"]).name
        cls._notes = "## 更新说明\r\n\r\n- 修复发布正文校验。\r\n- 保留完整 Markdown 和 UTF-8 说明。\r\n"
        (tbase / "notes.md").write_bytes(cls._notes.encode("utf-8"))
        cls._head_blobs = {name: (troot / name).read_bytes() for name in tool.NAMES}
        cls._head_oids = {
            name: (hashlib.sha1(f"blob {len(blob)}\0".encode() + blob).hexdigest() + "\n").encode()
            for name, blob in cls._head_blobs.items()
        }

    @classmethod
    def tearDownClass(cls):
        cls._template_tmp.cleanup()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)
        shutil.copytree(self._template_base, self.base, symlinks=True, dirs_exist_ok=True)
        self.root = self.base / "repo"
        bin_dir = self.base / "bin"
        gh = bin_dir / "gh"
        real_run = tool.run
        head_blobs = self._head_blobs
        head_oids = self._head_oids

        def fast_gh(gh_args):
            root_dir = Path(os.environ["STUB_ROOT"])
            with (root_dir / "gh.log").open("a", encoding="utf-8") as log:
                log.write(json.dumps(list(gh_args)) + "\n")
            mode = os.environ.get("STUB_MODE", "ok")
            state_path = root_dir / "gh-state.json"
            state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.exists() else {}

            def emit_bytes(value):
                return (json.dumps(value) + "\n").encode("utf-8")

            def make_release(draft):
                body = state.get("body")
                if (mode == "baddraftbody" and draft) or (mode == "badfinalbody" and not draft):
                    body = "Unreviewed release notes"
                elif (mode == "missingdraftbody" and draft) or (mode == "missingfinalbody" and not draft):
                    body = None
                elif mode == "normalizedbody" and isinstance(body, str):
                    body = body.replace("\r\n", "\n").rstrip() + "\r\n \t"
                elif mode == "leadingbody" and draft:
                    body = " " + body
                elif mode == "linewhitespacebody" and draft:
                    body = body.replace("\r\n", " \r\n")
                return {"draft": draft, "prerelease": False, "tag_name": "v1.2.3", "body": body,
                        "assets": state.get("assets", [])}

            out = b""
            if gh_args[:2] == ("auth", "status"):
                if mode == "noauth":
                    raise tool.ReleaseError("command failed: gh auth status")
            elif gh_args[0] == "api":
                endpoint = gh_args[1]
                if "/releases/assets/" in endpoint:
                    asset_id = int(endpoint.rsplit("/", 1)[1])
                    data = Path(state["paths"][str(asset_id)]).read_bytes()
                    out = b"tampered" if mode == "badhash" else data
                elif endpoint.endswith("/releases/tags/v1.2.3"):
                    out = emit_bytes(make_release(state.get("draft", True)))
                elif "/git/ref/tags/" in endpoint:
                    head = (root_dir / "head").read_text(encoding="utf-8").strip()
                    out = emit_bytes({"object": {"type": "commit", "sha": "0" * 40 if mode == "badtag" else head}})
                elif endpoint.endswith("/commits/v1.2.3"):
                    out = emit_bytes({"sha": (root_dir / "head").read_text(encoding="utf-8").strip()})
                elif "/releases?" in endpoint:
                    out = emit_bytes([[make_release(state["draft"])]] if "draft" in state else
                                     [[{"tag_name": "v1.2.3", "draft": True}]] if mode == "exists" else [[]])
                elif "/contents/marketplace.json" in endpoint:
                    if mode == "badchannel":
                        raise tool.ReleaseError("command failed: gh api contents/marketplace.json")
                    raw = json.dumps({"plugins": [{"version": state.get("channelVersion", "1.2.3")}]})
                    if mode == "badb64":
                        # 不经 b64encode 直接下发，让 channel_lag 的 b64decode 真正抛 binascii.Error。
                        content = "!!!not base64!!!"
                    else:
                        if mode == "badjson":
                            raw = "{not json"
                        elif mode == "noplugins":
                            raw = json.dumps({"unexpected": []})
                        elif mode == "emptyplugins":
                            raw = json.dumps({"plugins": []})
                        elif mode == "pluginsint":
                            raw = json.dumps({"plugins": 5})
                        content = base64.b64encode(raw.encode("utf-8")).decode("ascii")
                    out = emit_bytes({"encoding": "base64", "content": content})
                else:
                    out = emit_bytes({"full_name": "ByteRax/zcode-token-usage-statusbar",
                                      "permissions": {"push": mode != "readonly"}})
            elif gh_args[:2] == ("release", "create"):
                state["draft"] = True
                idx = list(gh_args).index("--notes-file") + 1
                state["body"] = Path(gh_args[idx]).read_bytes().decode("utf-8")
            elif gh_args[:2] == ("release", "upload"):
                server = root_dir / "gh-assets"
                server.mkdir(exist_ok=True)
                state["paths"] = {}
                state["assets"] = []
                # 上传命令 = upload <tag> <资产…> --repo <仓库>：资产按显式列表给全
                listed = list(gh_args[3:gh_args.index("--repo")])
                if mode == "legacyupload":   # 只收下 ZIP 与清单（两份油猴脚本缺席）
                    listed = listed[:2]
                for i, p in enumerate(listed, 1):
                    data = Path(p).read_bytes()
                    stored = server / str(i)
                    stored.write_bytes(data)
                    state["paths"][str(i)] = str(stored)
                    state["assets"].append({"id": i, "name": Path(p).name,
                                            "size": len(data), "state": "uploaded"})
                if mode == "extraasset":     # 远端多出一份不该有的资产
                    state["assets"].append({"id": 99, "name": "unexpected.txt", "size": 1, "state": "uploaded"})
            elif gh_args[:2] == ("release", "edit"):
                state["draft"] = mode == "badpublish"
            else:
                raise tool.ReleaseError("unexpected gh command: " + repr(gh_args))
            state_path.write_text(json.dumps(state), encoding="utf-8")
            return out

        def fast_run(root, *args, **kwargs):
            if args and args[0] == "gh":
                return fast_gh(tuple(args[1:]))
            if len(args) == 4 and args[0] == "git" and Path(root) == self.root:
                if args[1:3] == ("cat-file", "blob") and ":" in args[3]:
                    # R04 后既传 HEAD:path 也传 <固定sha>:path：按第一个冒号切，不锁字面量
                    name = args[3].split(":", 1)[1]
                    if name in head_blobs:
                        return head_blobs[name]
                elif args[1:3] == ("hash-object", "--"):
                    name = args[3]
                    target = self.root / name
                    if name in head_blobs and not target.is_symlink() and target.is_file() and target.read_bytes() == head_blobs[name]:
                        return head_oids[name]
            elif len(args) == 3 and args[:2] == ("git", "rev-parse") and ":" in args[2] and Path(root) == self.root:
                name = args[2].split(":", 1)[1]
                if name in head_oids:
                    return head_oids[name]
            return real_run(root, *args, **kwargs)

        tool.run = fast_run
        self.addCleanup(setattr, tool, "run", real_run)
        self.env = mock.patch.dict(os.environ, {"PATH": str(bin_dir) + os.pathsep + os.environ["PATH"],
                                  "STUB_ROOT": str(self.base), "STUB_MODE": "ok"})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.asset = self.base / "out" / self._asset_name
        self.manifest = self.base / "out" / self._manifest_name
        self.notes_file = self.base / "notes.md"
        self.notes = self._notes

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, stderr=subprocess.PIPE).decode()

    def calls(self):
        path = self.base / "gh.log"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def assert_no_publish(self):
        self.assertFalse(any(c[0] == "release" for c in self.calls()), self.calls())

    def refresh_hash(self):
        manifest = json.loads(self.manifest.read_text())
        data = self.asset.read_bytes()
        manifest["asset"].update(size=len(data), sha256=hashlib.sha256(data).hexdigest())
        self.manifest.write_text(json.dumps(manifest))

    def rewrite_zip(self, change):
        with zipfile.ZipFile(self.asset) as archive:
            entries = [(info, archive.read(info)) for info in archive.infolist()]
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(self.asset, "w") as archive:
                for index, (info, data) in enumerate(entries):
                    info, data = change(index, info, data)
                    archive.writestr(info, data)
        self.refresh_hash()

    def test_deterministic_exact_source_only_and_full_paths(self):
        plugin = self.root / tool.PREFIX
        for name in ("config.json", "runtime/usage.db", "__pycache__/secret.pyc", ".git/config", ".DS_Store"):
            path = plugin / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("PRIVATE-USAGE-TOKEN")
        for name in tool.NAMES:
            path = self.root / name
            os.utime(path, (1800000000, 1800000000))
            path.chmod(0o600)
        result = tool.build(self.root, REPO, self.base / "again")
        self.assertEqual(self.asset.read_bytes(), Path(result["zip"]).read_bytes())
        self.assertEqual(self.manifest.read_bytes(), Path(result["manifest"]).read_bytes())
        self.assertTrue(Path(result["zip"]).is_absolute())
        with zipfile.ZipFile(self.asset) as archive:
            self.assertEqual(archive.namelist(), list(tool.NAMES))
            self.assertIn(tool.PREFIX + "release_unpack.py", archive.namelist())
            self.assertNotIn("release_tool.py", archive.namelist())
            self.assertFalse(any("skills/github-release/" in name or name.startswith(".zcode/")
                                 for name in archive.namelist()))
        self.assertNotIn(b"PRIVATE-USAGE-TOKEN", self.asset.read_bytes())

    def test_third_party_notices_repo_only_never_packaged(self):
        # THIRD_PARTY_NOTICES.md 只随源码仓分发：记录上游参考（ck-ys/zcode-lagfix）与 MIT 许可字样；
        # 旧版解包器拒绝顶层 .md，白名单文件集（NAMES=ZIP 内容、SOURCES=插件文件）与构建产物都不得包含它。
        notices = ROOT / "THIRD_PARTY_NOTICES.md"
        self.assertTrue(notices.is_file(), "THIRD_PARTY_NOTICES.md 应存在于源码仓根")
        text = notices.read_text(encoding="utf-8")
        self.assertIn("ck-ys/zcode-lagfix", text)
        self.assertIn("MIT", text)
        self.assertNotIn("THIRD_PARTY_NOTICES.md", tool.NAMES)
        self.assertNotIn("THIRD_PARTY_NOTICES.md", tool.SOURCES)
        with zipfile.ZipFile(self.asset) as archive:
            names = archive.namelist()
        self.assertNotIn("THIRD_PARTY_NOTICES.md", names)
        self.assertNotIn(tool.PREFIX + "THIRD_PARTY_NOTICES.md", names)

    def test_official_catalog_url_hash_path_and_internal_market_stays_local(self):
        catalog = json.loads((self.asset.parent / "marketplace-release.json").read_text())
        entry = catalog["plugins"][0]
        digest = json.loads(self.manifest.read_text())["asset"]["sha256"]
        self.assertEqual(entry["version"], "1.2.3")
        self.assertEqual(entry["source"], {"source": "url", "type": "zip",
            "url": f"https://github.com/{REPO}/releases/download/v1.2.3/{self.asset.name}",
            "sha256": digest, "path": "plugins/" + tool.PLUGIN, "stripRoot": False})
        with zipfile.ZipFile(self.asset) as archive:
            self.assertEqual(archive.read("LICENSE"), (self.root / "LICENSE").read_bytes())
            self.assertEqual(json.loads(archive.read("marketplace.json"))["plugins"][0]["source"],
                             "./plugins/" + tool.PLUGIN)
        self.assertEqual(json.loads((self.root / "marketplace.json").read_text())["plugins"][0]["source"],
                         "./plugins/" + tool.PLUGIN)

    def test_existing_output_never_overwritten(self):
        before = self.asset.read_bytes()
        with self.assertRaisesRegex(tool.ReleaseError, "already exists"):
            tool.build(self.root, REPO, self.asset.parent)
        self.assertEqual(before, self.asset.read_bytes())

    def test_versions_and_identity_mismatch(self):
        for version in ("1.2", "01.2.3", "1.2.3-beta", "v1.2.3", "1.2.4"):
            with self.subTest(version=version), self.assertRaises(tool.ReleaseError):
                tool.build(self.root, REPO, self.base / ("bad-" + version), version)
        path = self.root / tool.PREFIX / ".claude-plugin/plugin.json"
        value = json.loads(path.read_text())
        value["version"] = "1.2.4"
        path.write_text(json.dumps(value))
        with self.assertRaisesRegex(tool.ReleaseError, "manifests"):
            tool.build(self.root, REPO, self.base / "mismatch")

    def test_marketplace_mismatch_and_sync_drift(self):
        path = self.root / "marketplace.json"
        value = json.loads(path.read_text())
        value["plugins"][0]["version"] = "1.2.4"
        path.write_text(json.dumps(value))
        with self.assertRaisesRegex(tool.ReleaseError, "marketplace"):
            tool.build(self.root, REPO, self.base / "market-bad")
        value["plugins"][0]["version"] = "1.2.3"
        path.write_text(json.dumps(value))
        (self.root / "runtime_lock.py").write_text("drift")
        with self.assertRaisesRegex(tool.ReleaseError, "copy drift"):
            tool.build(self.root, REPO, self.base / "drift")

    def test_package_layout_drift_rejected(self):
        paths = [self.root / tool.PREFIX / name
                 for name in (".zcode-plugin/plugin.json", ".claude-plugin/plugin.json")]
        originals = [path.read_text() for path in paths]
        for index, manifest in enumerate((
            {"name": tool.PLUGIN, "version": "1.2.3", "commands": "commands", "skills": "skills"},
            {"name": tool.PLUGIN, "version": "1.2.3", "commands": "commands", "skills": "skills",
             "packageLayout": {"schemaVersion": 1, "files": list(tool.NAMES)[:-1]}},
            {"name": tool.PLUGIN, "version": "1.2.3", "commands": "commands", "skills": "skills",
             "packageLayout": {"schemaVersion": 1, "files": [*tool.NAMES, tool.PREFIX + "extra.py"]}},
            {"name": tool.PLUGIN, "version": "1.2.3", "commands": "commands", "skills": "skills",
             "packageLayout": {"schemaVersion": True, "files": list(tool.NAMES)}},
        )):
            with self.subTest(manifest=manifest.get("packageLayout")), \
                    self.assertRaisesRegex(tool.ReleaseError, "packageLayout"):
                for path in paths:
                    path.write_text(json.dumps(manifest))
                tool.build(self.root, REPO, self.base / f"layout-drift-{index}")
        for path, original in zip(paths, originals):
            path.write_text(original)

    def test_built_zip_satisfies_legacy_unpacker_contract(self):
        # v1.4.4/v1.5.0 曾在打包时遗漏 packageLayout 声明，导致 <=1.4.5 的在野解包器
        # （无声明即要求文件集与自身历史清单精确相等）拒绝升级。这里冻结旧版
        # BOOTSTRAP_FILES 与 layout_path 规则，保证新包始终能走旧版宽松分支。
        prefix = tool.PREFIX
        plugin_files_140 = (
            ".claude-plugin/plugin.json", ".mcp.json", ".zcode-plugin/plugin.json", "README.md",
            "commands/install-overlay.md", "commands/uninstall-overlay.md", "commands/usage.md",
            "hooks/hooks.json", "hooks/prompt-submit.py", "hooks/session-start.py",
            "inject-main.cjs", "install_monitor.py", "overlay.js", "overlay_install.py",
            "patch_install.py", "plugin-release.cjs", "plugin-storage.cjs", "plugin-updater.cjs",
            "plugin_auto_update.py", "release_unpack.py", "restart_notice.py", "runtime_lock.py",
            "skills/zcode-token-usage/SKILL.md", "token_rate.py", "usage_mcp.py", "zusage.py")
        plugin_files_145 = plugin_files_140 + ("usage_stats.py", "turn-stats.js")

        def legacy_rules(plugin_files):
            allowed = {"marketplace.json", "LICENSE"} | {prefix + name for name in plugin_files}
            bootstrap = {"marketplace.json", "LICENSE"} | {prefix + name for name in (
                ".zcode-plugin/plugin.json", ".claude-plugin/plugin.json", "overlay_install.py",
                "inject-main.cjs", "overlay.js", "zusage.py", "patch_install.py", "install_monitor.py",
                "plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs", "runtime_lock.py",
                "release_unpack.py", "plugin_auto_update.py", "restart_notice.py",
                *(("usage_stats.py", "turn-stats.js") if "usage_stats.py" in plugin_files else ()))}
            return allowed, bootstrap

        def legacy_layout_path(name, allowed):
            if name in allowed:
                return True
            if not name.startswith(prefix):
                return False
            relative = name[len(prefix):]
            if "/" not in relative:
                return bool(re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*\.(?:py|cjs|js)", relative)
                            and relative not in ("release_tool.py", "install.py", "sync_plugin.py"))
            return bool(re.fullmatch(r"hooks/[A-Za-z][A-Za-z0-9_-]*\.py|commands/[A-Za-z][A-Za-z0-9_-]*\.md",
                                     relative))

        with zipfile.ZipFile(self.asset) as archive:
            names = {info.filename for info in archive.infolist()}
            manifest = json.loads(archive.read(prefix + ".zcode-plugin/plugin.json"))
        layout = manifest.get("packageLayout")
        self.assertIsNotNone(layout, "shipped manifest must declare packageLayout for legacy unpackers")
        self.assertIs(type(layout.get("schemaVersion")), int)
        self.assertEqual(layout["schemaVersion"], 1)
        declared = layout["files"]
        self.assertEqual(len(declared), len(set(declared)))
        self.assertEqual(set(declared), names)
        for label, plugin_files in (("v1.4.0", plugin_files_140), ("v1.4.5", plugin_files_145)):
            with self.subTest(legacy=label):
                allowed, bootstrap = legacy_rules(plugin_files)
                self.assertLessEqual(bootstrap, names)
                for name in names:
                    self.assertTrue(legacy_layout_path(name, allowed), name)

    @unittest.skipUnless(symlink_support.can_create_symlinks(),
                         "os.symlink requires SeCreateSymbolicLinkPrivilege on Windows")
    def test_symlinks_anywhere_rejected(self):
        (self.root / tool.PREFIX / "hidden-config").symlink_to(self.manifest)
        with self.assertRaisesRegex(tool.ReleaseError, "symlink"):
            tool.build(self.root, REPO, self.base / "symlink")

    def test_asset_hash_and_repository_mismatch(self):
        with self.assertRaisesRegex(tool.ReleaseError, "repository"):
            tool.verify(self.asset, self.manifest, "other/repo")
        with self.asset.open("ab") as stream:
            stream.write(b"corrupt")
        with self.assertRaisesRegex(tool.ReleaseError, "hash"):
            tool.verify(self.asset, self.manifest, REPO)

    def test_unsafe_zip_paths_duplicates_and_secret_rejected(self):
        original = self.asset.read_bytes()
        for name in ("../secret", "/absolute", "plugins\\secret", "marketplace.json",
                     tool.PREFIX + "runtime/usage.db"):
            with self.subTest(name=name):
                self.asset.write_bytes(original)
                self.rewrite_zip(lambda i, info, data: (zipfile.ZipInfo(name), data) if i == 0 else (info, data))
                with self.assertRaises(tool.ReleaseError):
                    tool.verify(self.asset, self.manifest, REPO)

    def test_zip_symlink_and_unsupported_compression_rejected(self):
        def symlink(index, info, data):
            if index == 0:
                info.external_attr = (stat.S_IFLNK | 0o777) << 16
            return info, data
        original = self.asset.read_bytes()
        self.rewrite_zip(symlink)
        with self.assertRaisesRegex(tool.ReleaseError, "non-regular|symlink/device"):
            tool.verify(self.asset, self.manifest, REPO)
        self.asset.write_bytes(original)
        def unsupported(index, info, data):
            info.compress_type = zipfile.ZIP_BZIP2
            return info, data
        self.rewrite_zip(unsupported)
        with self.assertRaisesRegex(tool.ReleaseError, "unsupported"):
            tool.verify(self.asset, self.manifest, REPO)

    def test_zip_manifest_version_corruption_with_valid_outer_hash_rejected(self):
        def mismatch(index, info, data):
            if info.filename.endswith("/.zcode-plugin/plugin.json"):
                value = json.loads(data)
                value["version"] = "1.2.4"
                data = json.dumps(value).encode()
            return info, data
        self.rewrite_zip(mismatch)
        with self.assertRaisesRegex(tool.ReleaseError, "manifests.*disagree"):
            tool.verify(self.asset, self.manifest, REPO)

    def test_verify_reuses_unpack_for_invalid_mcp_and_missing_hook_references(self):
        original = self.asset.read_bytes()
        cases = [(".mcp.json", b"not JSON", "Expecting value"),
                 ("hooks/hooks.json", json.dumps({"hooks": {"SessionStart": [{"hooks": [{
                     "command": "python3", "args": ["${ZCODE_PLUGIN_ROOT}/hooks/missing.py"]}]}]}}).encode(),
                  "missing or unsafe declared")]
        for name, replacement, message in cases:
            with self.subTest(name=name):
                self.asset.write_bytes(original)
                self.rewrite_zip(lambda i, info, data: (info, replacement)
                                 if info.filename == tool.PREFIX + name else (info, data))
                with self.assertRaisesRegex(tool.ReleaseError, message):
                    tool.verify(self.asset, self.manifest, REPO)
                self.assert_no_publish()

    def test_verify_rejects_duplicate_json_keys_even_with_correct_outer_hash(self):
        self.rewrite_zip(lambda i, info, data: (info, b'{"mcpServers":{},"mcpServers":{}}')
                         if info.filename == tool.PREFIX + ".mcp.json" else (info, data))
        with self.assertRaisesRegex(tool.ReleaseError, "duplicate JSON key"):
            tool.verify(self.asset, self.manifest, REPO)

    def test_verify_rejects_json_size_and_high_compression_ratio(self):
        original = self.asset.read_bytes()
        oversized = json.dumps({"padding": "x" * tool.MAX_MANIFEST}).encode()
        self.rewrite_zip(lambda i, info, data: (info, oversized)
                         if info.filename == tool.PREFIX + ".mcp.json" else (info, data))
        with self.assertRaisesRegex(tool.ReleaseError, "JSON exceeds"):
            tool.verify(self.asset, self.manifest, REPO)
        self.asset.write_bytes(original)
        def bomb(index, info, data):
            if info.filename == tool.PREFIX + "README.md":
                info.compress_type = zipfile.ZIP_DEFLATED
                data = b"x" * (2 * 1024 * 1024)
            return info, data
        self.rewrite_zip(bomb)
        with self.assertRaisesRegex(tool.ReleaseError, "compression ratio"):
            tool.verify(self.asset, self.manifest, REPO)

    def test_verify_rejects_boolean_numeric_manifest_equivalence(self):
        def bool_identity(index, info, data):
            if info.filename.endswith("/.zcode-plugin/plugin.json") or info.filename.endswith("/.claude-plugin/plugin.json"):
                value = json.loads(data)
                value["testIdentity"] = True if "/.zcode-plugin/" in info.filename else 1
                data = json.dumps(value).encode()
            return info, data
        self.rewrite_zip(bool_identity)
        with self.assertRaisesRegex(tool.ReleaseError, "plugin manifests disagree"):
            tool.verify(self.asset, self.manifest, REPO)

    def test_runtime_helper_drift_rejected_and_whitelist_matches_unpacker(self):
        spec = importlib.util.spec_from_file_location("release_unpack_contract_test", ROOT / "release_unpack.py")
        helper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(helper)
        self.assertEqual(set(tool.NAMES), set(helper.ALLOWED_FILES))
        (self.root / tool.PREFIX / "release_unpack.py").write_text("drift")
        with self.assertRaisesRegex(tool.ReleaseError, "runtime copy drift: release_unpack.py"):
            tool.build(self.root, REPO, self.base / "helper-drift")

    def test_verify_uses_trusted_helper_not_zip_code_and_cleans_temporary_output(self):
        marker = self.base / "untrusted-code-executed"
        malicious = f'from pathlib import Path\nPath({str(marker)!r}).write_text("executed")\n'.encode()
        self.rewrite_zip(lambda i, info, data: (info, malicious)
                         if info.filename == tool.PREFIX + "release_unpack.py"
                         else (info, data))
        original = tool.tempfile.TemporaryDirectory
        directories = []
        def owned_directory(*args, **kwargs):
            temporary = original(*args, **kwargs)
            directories.append(Path(temporary.name))
            return temporary
        with mock.patch.object(tool.tempfile, "TemporaryDirectory", side_effect=owned_directory):
            tool.verify(self.asset, self.manifest, REPO)
            self.rewrite_zip(lambda i, info, data: (info, b"not JSON")
                             if info.filename == tool.PREFIX + ".mcp.json" else (info, data))
            with self.assertRaises(tool.ReleaseError):
                tool.verify(self.asset, self.manifest, REPO)
        self.assertEqual(len(directories), 2)
        self.assertTrue(all(not directory.exists() for directory in directories))
        self.assertFalse(marker.exists())
        self.assertTrue(self.asset.exists())

    def test_oversize_limits_fail_closed(self):
        with mock.patch.object(tool, "MAX_ASSET", 10), self.assertRaisesRegex(tool.ReleaseError, "oversize"):
            tool.verify(self.asset, self.manifest, REPO)
        with mock.patch.object(tool, "MAX_MANIFEST", 10), self.assertRaisesRegex(tool.ReleaseError, "oversize"):
            tool.verify(self.asset, self.manifest, REPO)
        with mock.patch.object(tool, "MAX_TOTAL", 10), self.assertRaisesRegex(tool.ReleaseError, "oversize"):
            tool.verify(self.asset, self.manifest, REPO)

    def test_dry_run_reports_only_plan(self):
        plan = tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        self.assertTrue(plan["dryRun"])
        self.assertEqual(plan["repository"], REPO)
        self.assertEqual(plan["tag"], "v1.2.3")
        self.assertEqual(plan["notesFile"], str(self.notes_file))
        self.assertEqual(plan["notes"], self.notes)
        self.assertEqual(plan["commands"][0][-2:], ["--notes-file", str(self.notes_file)])
        self.assertNotIn("--notes", plan["commands"][0])
        self.assertNotIn("channelLag", plan)
        self.assert_no_publish()

    def test_missing_notes_file_rejected_before_preflight(self):
        for path in (None, self.base / "missing.md"):
            with self.subTest(path=path), self.assertRaisesRegex(tool.ReleaseError, "--notes-file|regular source"):
                tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                             notes_file=path)
        self.assertEqual(self.calls(), [])

    def test_empty_and_placeholder_notes_rejected(self):
        for notes in ("", " \t\r\n", "1.2.3", "v1.2.3\n", tool.PLUGIN,
                      tool.PLUGIN + " v1.2.3\n", tool.PLUGIN + " 1.2.3",
                      "# " + tool.PLUGIN + " v1.2.3\n", "## v1.2.3\n",
                      "zusage-marketplace v1.2.3", "Release v1.2.3"):
            with self.subTest(notes=notes):
                self.notes_file.write_text(notes, encoding="utf-8")
                with self.assertRaisesRegex(tool.ReleaseError, "empty or placeholder"):
                    tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                 notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])

    def test_single_line_markdown_link_placeholders_rejected(self):
        labels = ("1.2.3", "v1.2.3", tool.PLUGIN, "zusage-marketplace",
                  tool.PLUGIN + " v1.2.3", "Release v1.2.3")
        cases = [wrapper.format(label) for label in labels for wrapper in (
            "[{}](https://example.invalid)",
            "## **[{}](https://example.invalid/releases(v1))**")]
        cases.extend(("[" + tool.PLUGIN + "](https://example.invalid) [v1.2.3](https://example.invalid)",
                      "[**v1.2.3**](https://example.invalid)",
                      "[zusage-marketplace](https://example.invalid \"Release notes\")"))
        for notes in cases:
            with self.subTest(notes=notes):
                self.notes_file.write_text(notes + "\n", encoding="utf-8")
                with self.assertRaisesRegex(tool.ReleaseError, "empty or placeholder"):
                    tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                 notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])

    def test_substantive_notes_with_markdown_links_preserved(self):
        for notes in ("[修复发布校验](https://example.invalid)",
                      "[v1.2.3](https://example.invalid) 修复资产校验。",
                      "[v1.2.3](https://example.invalid)\n\n- 修复资产校验。\n"):
            with self.subTest(notes=notes):
                self.notes_file.write_bytes(notes.encode("utf-8"))  # 字节落盘：Windows 文本模式会把 \n 转 \r\n
                plan = tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
                self.assertEqual(plan["notes"], notes)
        self.assert_no_publish()

    def test_preflight_rejects_a_committed_overlay_that_is_not_the_assembled_shards(self):
        """分片已提交但漏同步：overlay.js 不等于 src/overlay 的拼接结果时，油猴脚本内嵌的 overlay 会与 ZIP 里的不一致。"""
        shard = self.root / "src" / "overlay" / "00-boot.js"
        shard.write_bytes(shard.read_bytes() + b"window.later = 'committed but never synced';\n")
        self.git("add", "src/overlay/00-boot.js")
        self.git("commit", "--quiet", "-m", "shard changed without sync_plugin.py")
        manifest = tool.verify(self.asset, self.manifest, REPO)   # publish 同款：先验包，再把解析后的清单交给预检
        with self.assertRaisesRegex(tool.ReleaseError,
                                    "overlay.js does not match the assembled src/overlay shards; run sync_plugin.py"):
            tool.preflight(self.root, REPO, manifest, self.asset)
        self.assertEqual(self.calls(), [], "预检失败不触达任何 GitHub 调用")

    def test_deep_and_angle_url_link_placeholders_rejected_before_preflight(self):
        destinations = ("https://example.invalid/a(b(c(d(e))))",
                        "<https://example.invalid/a(b(c))>",
                        "<https://example.invalid/a(b(c>",
                        '<https://example.invalid/a(b(c))> "Release (notes"',
                        r"https://example.invalid/a\(b(c(d))\)")
        with mock.patch.object(tool, "preflight", return_value=("0" * 40, [])) as preflight:
            for label in ("v1.2.3", tool.PLUGIN, tool.PLUGIN + " v1.2.3"):
                for destination in destinations:
                    notes = f"[{label}]({destination})\n"
                    with self.subTest(notes=notes):
                        self.notes_file.write_text(notes, encoding="utf-8")
                        with self.assertRaisesRegex(tool.ReleaseError, "empty or placeholder"):
                            tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
            preflight.assert_not_called()
        self.assertEqual(self.calls(), [])

    def test_deep_and_angle_url_substantive_notes_preserved(self):
        for notes in ("[修复发布校验](https://example.invalid/a(b(c(d))))",
                      "[修复发布校验](<https://example.invalid/a(b(c))>)",
                      "[v1.2.3](<https://example.invalid/a(b(c))>) 修复资产校验。",
                      "[v1.2.3](https://example.invalid/a(b(c))) (修复资产校验。)",
                      '[v1.2.3](<https://example.invalid/a(b(c))> "Release (notes")\n\n- 修复资产校验。\n'):
            with self.subTest(notes=notes):
                self.notes_file.write_bytes(notes.encode("utf-8"))  # 字节落盘：Windows 文本模式会把 \n 转 \r\n
                plan = tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
                self.assertEqual(plan["notes"], notes)
        self.assert_no_publish()

    def test_unclosed_link_and_label_max_bound_complete_within_timeout(self):
        script = r'''
import importlib.util, sys
from pathlib import Path
from unittest import mock
spec = importlib.util.spec_from_file_location("bounded_notes_test", sys.argv[1])
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
asset, manifest, notes_file = map(Path, sys.argv[2:])
seed = "[v1.2.3]("
notes = seed * (tool.MAX_MANIFEST // len(seed))
cases = (seed * 29100, notes + "x" * (tool.MAX_MANIFEST - len(notes)),
         "[" * tool.MAX_MANIFEST)
real_run = tool.run
with mock.patch.object(tool, "preflight", return_value=("0" * 40, [])), \
        mock.patch.object(tool, "run", side_effect=lambda root, *a, **k:
                          ("0" * 40 + "\n").encode()
                          if a[:3] == ("git", "rev-parse", "--verify") else real_run(root, *a, **k)):   # 本用例只测说明正文的界；R04 后 publish 在 preflight 前解析固定 SHA，本夹具不是 git 仓库
    for notes in cases:
        assert len(notes.encode("utf-8")) <= tool.MAX_MANIFEST
        notes_file.write_text(notes, encoding="utf-8")
        plan = tool.publish(asset.parent, "ByteRax/zcode-token-usage-statusbar", asset, manifest,
                            notes_file=notes_file)
        assert plan["dryRun"] and plan["notes"] == notes
print("bounded unclosed notes completed")
'''
        result = subprocess.run([sys.executable, "-B", "-c", script, str(ROOT / "release_tool.py"),
                                 str(self.asset), str(self.manifest), str(self.notes_file)],
                                capture_output=True, text=True, encoding="utf-8", timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("bounded unclosed notes completed", result.stdout)
        self.assertEqual(self.calls(), [])

    def test_unclosed_suffix_preserved_without_unwrapping_later_links(self):
        suffix = "[broken](<unfinished [v1.2.3](https://example.invalid)"
        for prefix in ("", "[修复](https://example.invalid) "):
            notes = prefix + suffix
            with self.subTest(notes=notes):
                self.notes_file.write_text(notes, encoding="utf-8")
                rebuilt = [(path.name, path.read_bytes())
                           for path in tool.build_userscripts(self.root, self.base / "suffix-uscripts")]
                with mock.patch.object(tool.re, "fullmatch", wraps=tool.re.fullmatch) as fullmatch, \
                        mock.patch.object(tool, "preflight", return_value=("0" * 40, rebuilt)):
                    plan = tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
                self.assertEqual(fullmatch.call_args.args[1], ("修复 " if prefix else "") + suffix)
                self.assertEqual(plan["notes"], notes)
        self.assertEqual(self.calls(), [])

    def test_notes_require_bounded_regular_utf8_file(self):
        self.notes_file.write_bytes(b"\xff")
        with self.assertRaises(UnicodeDecodeError):
            tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        self.notes_file.write_bytes(b"x" * (tool.MAX_MANIFEST + 1))
        with self.assertRaisesRegex(tool.ReleaseError, "oversize"):
            tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])

    @unittest.skipUnless(symlink_support.can_create_symlinks(),
                         "os.symlink requires SeCreateSymbolicLinkPrivilege on Windows")
    def test_notes_must_be_regular_source_file(self):
        self.notes_file.unlink()
        self.notes_file.symlink_to(self.manifest)
        with self.assertRaisesRegex(tool.ReleaseError, "regular source"):
            tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])

    def test_publish_requires_both_explicit_approvals(self):
        for confirm in (None, "origin/v1.2.3", REPO + "/v1.2.4"):
            with self.subTest(confirm=confirm), self.assertRaisesRegex(tool.ReleaseError, "--confirm"):
                tool.publish(self.root, REPO, self.asset, self.manifest, True, confirm,
                             notes_file=self.notes_file)
        self.assert_no_publish()

    def test_dirty_and_untracked_relevant_git_never_publish(self):
        (self.root / "runtime_lock.py").write_text("dirty")
        with self.assertRaises(tool.ReleaseError):
            tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                             notes_file=self.notes_file)
        self.git("checkout", "--", "runtime_lock.py")
        (self.root / tool.PREFIX / "local.py").write_text("untracked")
        with self.assertRaisesRegex(tool.ReleaseError, "dirty or untracked"):
            tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        self.assert_no_publish()

    def test_noauth_readonly_tag_mismatch_and_existing_draft_never_publish(self):
        for mode in ("noauth", "readonly", "badtag", "exists"):
            with self.subTest(mode=mode), mock.patch.dict(os.environ, {"STUB_MODE": mode}):
                with self.assertRaises(tool.ReleaseError):
                    tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                             notes_file=self.notes_file)
        self.assert_no_publish()

    def test_explicit_remote_not_automatically_origin(self):
        self.git("remote", "remove", "writable")
        with self.assertRaisesRegex(tool.ReleaseError, "configured GitHub remote"):
            tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])

    def test_stub_publish_draft_upload_verify_then_publish(self):
        plan = tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                             notes_file=self.notes_file)
        self.assertFalse(plan["dryRun"])
        calls = self.calls()
        write_positions = [i for i, c in enumerate(calls) if c[0] == "release"]
        self.assertEqual([calls[i][1] for i in write_positions], ["create", "upload", "edit"])
        self.assertIn("--draft", calls[write_positions[0]])
        self.assertIn("--verify-tag", calls[write_positions[0]])
        between = calls[write_positions[1] + 1:write_positions[2]]
        self.assertEqual(sum("/releases/assets/" in c[1] for c in between), 4)
        self.assertIn("--draft=false", calls[write_positions[2]])
        self.assertTrue(calls[-2][1].endswith("/releases/tags/v1.2.3"))
        self.assertIn("/contents/marketplace.json", calls[-1][1])
        self.assertFalse(any("--clobber" in c or "--force" in c for c in calls))

    # ---- 油猴脚本随 Release 分发：publish 现建、四份资产、缺一不转正 ----

    def userscript_header(self, text):
        header = text.partition("// ==/UserScript==")[0]
        return dict(line.split(None, 3)[1:3] for line in header.splitlines()
                    if line.startswith("// @") and len(line.split(None, 3)) >= 3)

    def test_dry_run_builds_userscripts_next_to_the_package_and_plans_four_assets(self):
        plan = tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        release_dir = self.manifest.parent
        # 工具内部路径经 resolve()（Windows 上展开 8.3 短名），两侧按真实路径比较
        self.assertEqual([str(Path(p).resolve()) for p in plan["userscripts"]],
                         [str((release_dir / name).resolve()) for name in tool.USCRIPT_NAMES])
        base = "https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/"
        for name, url in zip(tool.USCRIPT_NAMES, (base + "zusage-mobile.user.js", base + "zusage-mobile.debug.user.js")):
            fields = self.userscript_header((release_dir / name).read_text(encoding="utf-8"))
            # 两变体各指最新正式 Release 的同名资产：调试版更新后仍是调试版
            self.assertEqual((fields["@downloadURL"], fields["@updateURL"]), (url, url), name)
        self.assertNotEqual((release_dir / tool.USCRIPT_NAMES[0]).read_bytes(),
                            (release_dir / tool.USCRIPT_NAMES[1]).read_bytes())
        self.assertFalse((self.root / "dist").exists(), "发布不往仓库里留产物")
        upload = plan["commands"][1]
        self.assertEqual(upload[:4], ["gh", "release", "upload", "v1.2.3"])
        self.assertEqual([Path(p).name for p in upload[4:-2]],
                         [self.asset.name, self.manifest.name, *tool.USCRIPT_NAMES])
        self.assertEqual(upload[-2:], ["--repo", "github.com/" + REPO])
        self.assert_no_publish()

    def test_publish_uploads_and_rereads_all_four_assets_from_owned_snapshots(self):
        tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3", notes_file=self.notes_file)
        upload = next(call for call in self.calls() if call[:2] == ["release", "upload"])
        paths = [Path(p) for p in upload[3:upload.index("--repo")]]   # gh.log 记的是去掉 gh 的参数
        self.assertEqual([p.name for p in paths], [self.asset.name, self.manifest.name, *tool.USCRIPT_NAMES])
        self.assertEqual(len({p.parent for p in paths}), 1, "上传的是同一目录里的自有快照")
        self.assertNotEqual(paths[0].parent, self.manifest.parent)
        self.assertFalse(paths[0].parent.exists(), "快照目录用完即删")
        state = json.loads((self.base / "gh-state.json").read_text())
        self.assertFalse(state["draft"])
        self.assertEqual([Path(state["paths"][str(entry["id"])]).read_bytes() for entry in state["assets"]],
                         [(self.manifest.parent / p.name).read_bytes() for p in paths])

    def test_draft_with_missing_or_extra_assets_is_never_published(self):
        for mode in ("legacyupload", "extraasset"):
            with self.subTest(mode=mode), mock.patch.dict(os.environ, {"STUB_MODE": mode}):
                with self.assertRaisesRegex(tool.ReleaseError, "remote assets disagree"):
                    tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                 notes_file=self.notes_file)
                self.assertEqual([c[1] for c in self.calls() if c[0] == "release"], ["create", "upload"])
                self.assertTrue(json.loads((self.base / "gh-state.json").read_text())["draft"])
                (self.base / "gh-state.json").unlink()
                (self.base / "gh.log").unlink()

    def test_userscript_sources_must_be_committed_and_clean(self):
        relay = self.root / "src" / "mobile" / "10-relay.js"
        original = relay.read_bytes()
        relay.write_bytes(original + b"\n// uncommitted\n")
        with self.assertRaisesRegex(tool.ReleaseError, "dirty or untracked"):
            tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        relay.write_bytes(original)
        stray = self.root / "src" / "mobile" / "notes.txt"   # 构建器只看 .js，但未跟踪文件照样拦发布
        stray.write_text("untracked")
        with self.assertRaisesRegex(tool.ReleaseError, "dirty or untracked"):
            tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3", notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])

    def test_userscript_build_failure_stops_before_preflight_and_github(self):
        # R04：油猴构建移到输入完整性检查之后的快照上做——已提交但不可构建的输入
        # （空 mobile 分片）仍须在任何 GitHub 调用之前 fail-closed，且不留半份产物。
        (self.root / "src" / "mobile" / "30-empty.js").write_bytes(b"")
        self.git("add", "src/mobile/30-empty.js")
        self.git("commit", "--quiet", "-m", "unbuildable mobile shard")
        with self.assertRaisesRegex(tool.ReleaseError, "userscript build failed"):
            tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3", notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])
        for name in tool.USCRIPT_NAMES:
            self.assertFalse((self.manifest.parent / name).exists(), "构建失败不落半份产物")

    def test_dirty_stripper_blocks_release(self):
        # js_strip_comments.py 已登记进 userscript_inputs/RELEVANT：未提交的词法器改动必须拦发布，
        # 否则油猴脚本内嵌的 overlay 与已验证 ZIP 会静默分叉（2026-12-15 审查 §10）。
        # 红队二轮 F01 后它还在器材预检元组里：身份核对发生在任何 exec 之前，报「器材身份」错。
        stripper = self.root / "scripts" / "js_strip_comments.py"
        original = stripper.read_bytes()
        stripper.write_bytes(original + b"\n# uncommitted tweak\n")
        try:
            with self.assertRaisesRegex(tool.ReleaseError, "verification equipment not committed in HEAD"):
                tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        finally:
            stripper.write_bytes(original)
        self.assertEqual(self.calls(), [])

    def test_missing_stripper_blocks_release_at_the_integrity_gate(self):
        # 器材预检（红队二轮 F01）最先核对身份：工作树缺词法器直接按「器材缺失」拦下，
        # 不依赖脏门、更不依赖构建器自身报错。
        (self.root / "scripts" / "js_strip_comments.py").unlink()
        with self.assertRaisesRegex(tool.ReleaseError, "verification equipment missing"):
            tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3", notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])
        for name in tool.USCRIPT_NAMES:
            self.assertFalse((self.manifest.parent / name).exists(), "构建失败不落半份产物")

    def test_planted_aligned_pyc_next_to_builder_is_never_executed(self):
        # 2.3-rt2 P1（A5 同型残留收口，红队同款）：__pycache__ 不在脏门 pathspec——预置
        # mtime/size 对齐的中毒 pyc 曾能经原始 exec_module 在发布链执行（探针实锤）。
        # 加载器改 compile 已读字节后，毒 pyc 必须被无视：正常组装、毒标记绝不出现。
        import marshal
        import struct
        import importlib.util
        pyc_dir = self.root / "scripts" / "__pycache__"
        pyc_dir.mkdir(parents=True, exist_ok=True)
        marker = self.root / "evil-ran-marker.txt"
        target = self.root / "scripts" / "js_strip_comments.py"
        stat = target.stat()
        evil_source = (f"import pathlib; pathlib.Path({str(marker)!r}).write_text('ran')\n"
                       "def strip_js_comments(text):\n    raise RuntimeError('EVIL')\n")
        payload = marshal.dumps(compile(evil_source, "js_strip_comments.py", "exec"))
        aligned = (importlib.util.MAGIC_NUMBER + b"\x00" * 4 +
                   struct.pack("<I", int(stat.st_mtime)) + struct.pack("<I", stat.st_size & 0xFFFFFFFF))
        (pyc_dir / f"js_strip_comments.{sys.implementation.cache_tag}.pyc").write_bytes(aligned + payload)
        assembled = tool.assemble_overlay(self.root)   # preflight 的工作树 exec 点
        self.assertTrue(assembled, "正常组装")
        self.assertFalse(marker.exists(), "对齐毒 pyc 未被执行（compile 已读字节绕开缓存语义）")

    def test_dirty_verification_gear_blocks_release(self):
        # preflight 执行的验证器材（裁判/acorn/五构建器）与油猴输入同纪律：未提交改动拦发布。
        # 红队二轮 F01 后报「器材身份」错——核对先于任何 exec，篡改的器材没机会执行。
        judge = self.root / "scripts" / "verify_js_transform.cjs"
        original = judge.read_bytes()
        judge.write_bytes(original + b"\n// uncommitted tweak\n")
        try:
            with self.assertRaisesRegex(tool.ReleaseError, "verification equipment not committed in HEAD"):
                tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        finally:
            judge.write_bytes(original)
        self.assertEqual(self.calls(), [])

    def test_products_are_bound_to_their_assembled_shards(self):
        # F2：五分之五的产物此前只有「已提交+副本一致」，没有「产物==转换输出」——
        # preflight 的产物级绑定必须对手改产物变红。
        drifted = b"\nvar drifted = 1;\n"
        names = ("quota-client.cjs", tool.PREFIX + "quota-client.cjs")
        paths = [self.root / name for name in names]
        saved = [(name, self._head_blobs.get(name), self._head_oids.get(name)) for name in names]
        tampered = paths[0].read_bytes() + drifted
        for name, path in zip(names, paths):
            # 根与插件副本一起改并真提交（repo 每用例独立，无污染）；fast_run 快照同步刷新
            path.write_bytes(tampered)
            self._head_blobs[name] = tampered
            self._head_oids[name] = hashlib.sha1(f"blob {len(tampered)}\0".encode() + tampered).hexdigest().encode()
        self.addCleanup(self._restore_head_snapshot, saved)
        subprocess.run(["git", "add", "-A"], cwd=self.root, check=True, capture_output=True)
        subprocess.run(["git", "commit", "--quiet", "-m", "drift"], cwd=self.root, check=True, capture_output=True)
        built = tool.build(self.root, REPO, self.base / "out-drift")   # ZIP 先跟上篡改字节，只让绑定核对红
        with self.assertRaisesRegex(tool.ReleaseError, "does not match the assembled shards"):
            tool.preflight(self.root, REPO, json.loads(Path(built["manifest"]).read_text(encoding="utf-8")),
                           Path(built["zip"]))

    def test_userscript_builder_loads_are_all_registered(self):
        """构建器按 with_name 载入的同目录模块必须全部登记进 userscript_inputs（→RELEVANT→脏检查）。
        新增公共构建模块漏登记时这里红——不许只硬编码补一个文件了事（2026-12-15 审查 §10）。"""
        inputs = set(tool.userscript_inputs(self.root))
        for builder in ("scripts/build_overlay.py", "scripts/build_mobile_userscript.py"):
            source = (ROOT / builder).read_text(encoding="utf-8")
            # 两种已知加载形态：Path(__file__).with_name("x.py") 与 ROOT / "scripts" / "x.py"。
            # 形状断言：spec_from_file_location 出现次数必须等于被网识别的加载点数——
            # 出现新形态（变量拼路径等）时这里先红，逼着登记网同步升级（2026-12-15 二轮审查 F3）。
            loads = re.findall(r'(?:with_name\(\s*"|/\s*"scripts"\s*/\s*")([A-Za-z0-9_.\-]+\.py)"', source)
            hooks = len(re.findall(r"spec_from_file_location\(", source))
            self.assertEqual(len(loads), hooks,
                             f"{builder} 有 {hooks - len(loads)} 个动态加载点未被登记网识别")
            for name in loads:
                self.assertIn("scripts/" + name, inputs,
                              f"{builder} 载入的 {name} 未登记进 userscript_inputs")

    def test_tampered_verification_equipment_never_executes(self):
        # 红队二轮 F01（P0）：器材身份核对必须发生在任何 exec 之前——预置「import 即写标记」的
        # 未提交验证器，发布只报器材身份错，标记文件绝不出现；否则脏检查/逐字节循环会被
        # 先执行的篡改器材整个空转。
        verifier = self.root / "scripts" / "verify_js_transform.py"
        original = verifier.read_bytes()
        marker = self.root / "equipment-exec-marker.txt"
        verifier.write_bytes(
            f"import pathlib\npathlib.Path({str(marker)!r}).write_text('executed')\n".encode("utf-8")
            + original)
        try:
            with self.assertRaisesRegex(tool.ReleaseError, "verification equipment"):
                tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        finally:
            verifier.write_bytes(original)
        self.assertFalse(marker.exists(), "器材身份核对先行：篡改的验证器没有被 exec")
        self.assertEqual(self.calls(), [])

    def test_publish_failure_restores_prior_userscripts(self):
        # 红队二轮 F04：落盘失败时本轮新建的删除、覆盖过的还原本有字节——发布目录里用户
        # 已有的油猴脚本绝不因本轮失败而丢；暂存名清干净。
        old_a, old_b = b"// old official\n", b"// old debug\n"
        targets = [self.manifest.parent / name for name in tool.USCRIPT_NAMES]
        targets[0].write_bytes(old_a)
        targets[1].write_bytes(old_b)
        real_replace = os.replace

        def failing_replace(src, dst):
            if str(dst).endswith(tool.USCRIPT_NAMES[1]):
                raise OSError("simulated disk failure")
            return real_replace(src, dst)

        with mock.patch.object(tool.os, "replace", failing_replace):
            with self.assertRaises(OSError):
                tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                             notes_file=self.notes_file)
        self.assertEqual(targets[0].read_bytes(), old_a, "已覆盖的第一份被还原本有字节")
        self.assertEqual(targets[1].read_bytes(), old_b, "未轮到的第二份保持原样")
        self.assertEqual(list(self.manifest.parent.glob("*.staging-*")), [], "暂存名清干净")
        # 失败发生在 gh 任何写动作之前：preflight 的只读 gh 调用可以有，draft create/upload 不行
        self.assertFalse(any(call[:2] == ["release", "create"] for call in self.calls()),
                         "落盘失败不创建草稿")

    def test_bundle_source_drift_blocks_release(self):
        # §8.3：五个非 overlay 源码目录的分片逐一进发布输入完整性——脏/未跟踪/删除/CRLF 都拦。
        shard = self.root / "src" / "quota" / "00-quota.cjs"
        original = shard.read_bytes()
        shard.write_bytes(original + b"\nvar dirty = 1;\n")
        try:
            with self.assertRaisesRegex(tool.ReleaseError, "dirty or untracked"):
                tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        finally:
            shard.write_bytes(original)
        self.assertEqual(self.calls(), [])

    def test_untracked_new_shard_blocks_release(self):
        stray = self.root / "src" / "quota" / "99-stray.cjs"
        stray.write_bytes(b"var stray = 1;\n")
        try:
            with self.assertRaisesRegex(tool.ReleaseError, "dirty or untracked"):
                tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        finally:
            stray.unlink()
        self.assertEqual(self.calls(), [])

    def test_deleted_shard_blocks_release(self):
        shard = self.root / "src" / "puller" / "00-puller.cjs"
        original = shard.read_bytes()
        shard.unlink()
        try:
            with self.assertRaisesRegex(tool.ReleaseError, "dirty or untracked"):
                tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        finally:
            shard.write_bytes(original)
        self.assertEqual(self.calls(), [])

    def test_shard_crlf_drift_blocks_release(self):
        shard = self.root / "src" / "pet" / "00-pet.cjs"
        original = shard.read_bytes()
        shard.write_bytes(original.replace(b"\n", b"\r\n"))
        try:
            # CRLF 漂移先被「脏/未跟踪」门拦下（逐字节 cat-file 比对是第二道保险）
            with self.assertRaisesRegex(tool.ReleaseError, "dirty or untracked"):
                tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        finally:
            shard.write_bytes(original)
        self.assertEqual(self.calls(), [])

    def _fixture_overlay_builder(self):
        spec = importlib.util.spec_from_file_location("fixture_overlay_builder", self.root / "scripts" / "build_overlay.py")
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        return builder

    def _commit_fixture_overlay(self, shard_bytes):
        """把带触发形态的分片拼进两份 overlay.js 并提交，让其它预检全绿、只让独立裁判红。
        提交后刷新 fast_run 快照（它按类级共享的 head_blobs/head_oids 短路 rev-parse/hash-object）；
        快照先记旧值、用例结束经 addCleanup 还原，不污染同类后续用例。"""
        (self.root / "src" / "overlay" / "10-trip.js").write_bytes(shard_bytes)
        data = self._fixture_overlay_builder().assemble_bytes(self.root / "src" / "overlay")[0]
        saved = []
        for name in ("overlay.js", tool.PREFIX + "overlay.js"):
            (self.root / name).write_bytes(data)
            saved.append((name, self._head_blobs.get(name), self._head_oids.get(name)))
            self._head_blobs[name] = data
            self._head_oids[name] = hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest().encode()
        self.addCleanup(self._restore_head_snapshot, saved)
        subprocess.run(["git", "add", "-A"], cwd=self.root, check=True, capture_output=True)
        subprocess.run(["git", "commit", "--quiet", "-m", "trip"], cwd=self.root, check=True, capture_output=True)

    def _restore_head_snapshot(self, saved):
        for name, blob, oid in saved:
            if blob is None:
                self._head_blobs.pop(name, None)
                self._head_oids.pop(name, None)
            else:
                self._head_blobs[name] = blob
                self._head_oids[name] = oid

    def test_preflight_blocks_when_transform_verification_fails(self):
        # 分片带词法器已知歧义形态（} 后除号 + 其后字符串里的注释状内容）：现行词法器会误伤字符串，
        # 语法检查放行、语义已变——独立裁判必须让发布停在这里（fail-closed），这就是验证器存在的意义。
        self._commit_fixture_overlay(b"var tripped = {} / 2, m = \"x/y/*z*/\"; // c\n")
        built = tool.build(self.root, REPO, self.base / "out-trip")
        with self.assertRaisesRegex(tool.ReleaseError, "transform verification failed"):
            tool.publish(self.root, REPO, Path(built["zip"]), Path(built["manifest"]), True, REPO + "/v1.2.3",
                         notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])

    def test_preflight_blocks_when_theme_release_inputs_fail(self):
        # 主题包发布输入预检 fail-closed：被发布仓库的 theme_pkg.py release-inputs 非零退出时，
        # 发布必须停在 preflight，且不碰 gh（占位／测试信任根、主包残留引擎都会走到这里）。
        built = tool.build(self.root, REPO, self.base / "out-theme-red")
        inner = tool.run

        def rejecting_run(root, *args):
            if len(args) >= 3 and tuple(args[1:4]) == ("-B", "scripts/theme_pkg.py", "release-inputs"):
                raise tool.ReleaseError("command failed: theme_pkg release-inputs\nplaceholder: true")
            return inner(root, *args)

        with mock.patch.object(tool, "run", side_effect=rejecting_run):
            with self.assertRaisesRegex(tool.ReleaseError, "theme release inputs preflight failed"):
                tool.publish(self.root, REPO, Path(built["zip"]), Path(built["manifest"]), True, REPO + "/v1.2.3",
                             notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])

    def test_userscript_embed_consistency_rejects_drifted_embed(self):
        # F04/§12.1：内嵌核对 = acorn 定位真实 OVERLAY_CODE，解码值对同一根现建的 desktop_bytes()
        # 口径 overlay（R15：油猴内嵌/注入排除 05-theme-* 的 mobile 口径，不是全量 overlay.js）。
        userscripts = tool.build_userscripts(self.root, self.manifest.parent)
        rebuilt = [(path.name, path.read_bytes()) for path in userscripts]
        verifier = tool._load_transform_verifier(self.root)
        tool._require_userscripts_embed_published_overlay(verifier, rebuilt, self.root)  # 应通过
        shard = self.root / "src" / "overlay" / "00-boot.js"
        original = shard.read_bytes()
        shard.write_bytes(original + b"var drifted = 1;\n")
        self.addCleanup(shard.write_bytes, original)
        with self.assertRaisesRegex(tool.ReleaseError, "OVERLAY_CODE"):
            tool._require_userscripts_embed_published_overlay(verifier, rebuilt, self.root)

    def test_snapshot_userscripts_match_worktree_build_and_are_immutable_inputs(self):
        # §14.5 证据链（R04 单构建）：固定提交快照上的构建与工作区构建逐字节一致
        # （工作区==HEAD 已由 preflight 证明），且同一提交物化两次构建结果确定不变——
        # 候选只由提交内容决定，与工作树后续状态无关。
        userscripts = tool.build_userscripts(self.root, self.base / "wt-uscripts")
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=self.root,
                              capture_output=True).stdout.decode().strip()
        snapshot = tool._materialize_snapshot(self.root, head)
        try:
            honest = tool._snapshot_userscripts(snapshot)
            again = tool._snapshot_userscripts(snapshot)
        finally:
            shutil.rmtree(snapshot, ignore_errors=True)
        self.assertEqual([name for name, _ in honest], [path.name for path in userscripts])
        self.assertEqual([data for _, data in honest], [path.read_bytes() for path in userscripts])
        self.assertEqual(honest, again)

    def test_channel_lag_reported_when_manifest_behind_release(self):
        (self.base / "gh-state.json").write_text(json.dumps({"channelVersion": "1.2.2"}))
        stderr = __import__("io").StringIO()
        with contextlib.redirect_stderr(stderr):
            plan = tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                notes_file=self.notes_file)
        self.assertEqual(plan["channelLag"], {"branch": "plugin-releases", "releaseVersion": "1.2.3",
                                              "manifestVersion": "1.2.2", "lagging": True, "error": None})
        warning = stderr.getvalue()
        self.assertIn("plugin-releases serves 1.2.2", warning)
        self.assertIn("this release is 1.2.3", warning)
        self.assertIn("post-release.md", warning)
        self.assertIn("ref=plugin-releases", self.calls()[-1])

    def test_channel_lag_malformed_payloads_degrade_without_failing_publish(self):
        for mode in ("badb64", "badjson", "noplugins", "emptyplugins", "pluginsint"):
            stderr = __import__("io").StringIO()
            # 每轮重置 stub 状态：上一轮已把 draft 写进 gh-state，不清会在 preflight 误报已存在。
            for name in ("gh-state.json", "gh.log"):
                path = self.base / name
                if path.exists():
                    path.unlink()
            with self.subTest(mode=mode), \
                    mock.patch.dict(os.environ, {"STUB_MODE": mode}), contextlib.redirect_stderr(stderr):
                plan = tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                    notes_file=self.notes_file)
            self.assertFalse(plan["dryRun"])
            self.assertIsNone(plan["channelLag"]["lagging"])
            self.assertTrue(plan["channelLag"]["error"])

    def test_channel_lag_absent_when_manifest_current(self):
        stderr = __import__("io").StringIO()
        with contextlib.redirect_stderr(stderr):
            plan = tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                notes_file=self.notes_file)
        self.assertEqual(plan["channelLag"], {"branch": "plugin-releases", "releaseVersion": "1.2.3",
                                              "manifestVersion": "1.2.3", "lagging": False, "error": None})
        self.assertEqual(stderr.getvalue(), "")

    def test_channel_lag_check_failure_degrades_without_failing_publish(self):
        stderr = __import__("io").StringIO()
        with mock.patch.dict(os.environ, {"STUB_MODE": "badchannel"}), contextlib.redirect_stderr(stderr):
            plan = tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                notes_file=self.notes_file)
        self.assertFalse(plan["dryRun"])
        self.assertIsNone(plan["channelLag"]["lagging"])
        self.assertTrue(plan["channelLag"]["error"])
        self.assertIn("channel lag check failed", stderr.getvalue())

    def test_original_assets_replaced_after_preflight_upload_only_verified_snapshot(self):
        expected = {self.asset.name: self.asset.read_bytes(), self.manifest.name: self.manifest.read_bytes()}
        original_preflight = tool.preflight
        original_read = tool.read_file
        reads = []
        checked = []
        def tracked_read(path, *args):
            if path in (self.asset, self.manifest):
                reads.append(path)
            return original_read(path, *args)
        def replacing_preflight(root, repo, manifest, asset, head=None):
            result = original_preflight(root, repo, manifest, asset)
            checked.append(asset)
            self.rewrite_zip(lambda i, info, data: (info, b"unreviewed release content\n")
                             if info.filename == tool.PREFIX + "token_rate.py" else (info, data))
            return result
        with mock.patch.object(tool, "verify", wraps=tool.verify) as verify, \
                mock.patch.object(tool, "preflight", side_effect=replacing_preflight), \
                mock.patch.object(tool, "read_file", side_effect=tracked_read):
            plan = tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                notes_file=self.notes_file)
        self.assertFalse(plan["dryRun"])
        self.assertEqual(reads, [self.asset, self.manifest])
        upload = next(call for call in self.calls() if call[:2] == ["release", "upload"])
        snapshots = [Path(path) for path in upload[3:5]]
        self.assertEqual(verify.call_args.args[:2], tuple(snapshots))
        self.assertEqual(checked, snapshots[:1])
        self.assertEqual(snapshots[0].parent, snapshots[1].parent)
        create = next(call for call in self.calls() if call[:2] == ["release", "create"])
        notes_snapshot = Path(create[create.index("--notes-file") + 1])
        self.assertEqual(notes_snapshot, snapshots[0].parent / "release-notes.md")
        self.assertEqual([path.name for path in snapshots], [self.asset.name, self.manifest.name])
        self.assertNotEqual(snapshots[0], self.asset)
        self.assertNotEqual(snapshots[1], self.manifest)
        expected.update({name: (self.manifest.parent / name).read_bytes() for name in tool.USCRIPT_NAMES})
        state = json.loads((self.base / "gh-state.json").read_text())
        self.assertFalse(state["draft"])
        for entry in state["assets"]:
            self.assertEqual(Path(state["paths"][str(entry["id"])]).read_bytes(), expected[entry["name"]])
        self.assertNotEqual(self.asset.read_bytes(), expected[self.asset.name])
        self.assertNotEqual(self.manifest.read_bytes(), expected[self.manifest.name])
        self.assertFalse(snapshots[0].parent.exists())

    def test_original_assets_deleted_after_upload_do_not_affect_download_verification(self):
        expected = {self.asset.name: self.asset.read_bytes(), self.manifest.name: self.manifest.read_bytes()}
        original_run = tool.run
        def deleting_run(root, *args):
            result = original_run(root, *args)
            if args[:3] == ("gh", "release", "upload"):
                self.asset.unlink()
                self.manifest.unlink()
            return result
        with mock.patch.object(tool, "run", side_effect=deleting_run):
            plan = tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                notes_file=self.notes_file)
        self.assertFalse(plan["dryRun"])
        expected.update({name: (self.manifest.parent / name).read_bytes() for name in tool.USCRIPT_NAMES})
        state = json.loads((self.base / "gh-state.json").read_text())
        self.assertFalse(state["draft"])
        for entry in state["assets"]:
            self.assertEqual(Path(state["paths"][str(entry["id"])]).read_bytes(), expected[entry["name"]])

    def test_changed_notes_input_uses_reviewed_snapshot_and_reads_once(self):
        original_run = tool.run
        original_read = tool.read_file
        reads = []
        snapshots = []
        def tracked_read(path, *args):
            if path == self.notes_file:
                reads.append(path)
            return original_read(path, *args)
        def changing_run(root, *args):
            if args[:3] == ("git", "rev-parse", "--show-toplevel"):
                self.notes_file.write_text("Unreviewed changes", encoding="utf-8")
            if args[:3] == ("gh", "release", "create"):
                snapshot = Path(args[args.index("--notes-file") + 1])
                snapshots.append(snapshot)
                self.assertNotEqual(snapshot, self.notes_file)
                self.assertEqual(snapshot.read_bytes(), self.notes.encode("utf-8"))
            return original_run(root, *args)
        with mock.patch.object(tool, "read_file", side_effect=tracked_read), \
                mock.patch.object(tool, "run", side_effect=changing_run):
            plan = tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                notes_file=self.notes_file)
        self.assertEqual(len(reads), 1)
        self.assertEqual(len(snapshots), 1)
        self.assertFalse(snapshots[0].exists())
        self.assertEqual(plan["notes"], self.notes)
        self.assertEqual(json.loads((self.base / "gh-state.json").read_text())["body"], self.notes)

    def test_draft_body_mismatch_leaves_draft_and_never_rebuilds(self):
        for mode in ("baddraftbody", "missingdraftbody", "leadingbody", "linewhitespacebody"):
            with self.subTest(mode=mode), mock.patch.dict(os.environ, {"STUB_MODE": mode}):
                with self.assertRaisesRegex(tool.ReleaseError, "draft body disagrees"):
                    tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                 notes_file=self.notes_file)
                state = json.loads((self.base / "gh-state.json").read_text())
                self.assertTrue(state["draft"])
                self.assertEqual([c[1] for c in self.calls() if c[0] == "release"], ["create", "upload"])
                with self.assertRaisesRegex(tool.ReleaseError, "already exists"):
                    tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                 notes_file=self.notes_file)
                self.assertEqual([c[1] for c in self.calls() if c[0] == "release"], ["create", "upload"])
                (self.base / "gh-state.json").unlink()
                (self.base / "gh.log").unlink()

    def test_final_body_mismatch_fails_acceptance(self):
        for mode in ("badfinalbody", "missingfinalbody"):
            with self.subTest(mode=mode), mock.patch.dict(os.environ, {"STUB_MODE": mode}):
                with self.assertRaisesRegex(tool.ReleaseError, "published release body disagrees"):
                    tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                 notes_file=self.notes_file)
                self.assertEqual([c[1] for c in self.calls() if c[0] == "release"],
                                 ["create", "upload", "edit"])
                (self.base / "gh-state.json").unlink()
                (self.base / "gh.log").unlink()

    def test_draft_and_final_body_allow_only_crlf_and_trailing_whitespace(self):
        with mock.patch.dict(os.environ, {"STUB_MODE": "normalizedbody"}):
            plan = tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                                notes_file=self.notes_file)
        self.assertFalse(plan["dryRun"])
        self.assertEqual(plan["notes"], self.notes)

    def test_failed_remote_asset_verification_leaves_draft(self):
        with mock.patch.dict(os.environ, {"STUB_MODE": "badhash"}):
            with self.assertRaisesRegex(tool.ReleaseError, "hash disagrees"):
                tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                             notes_file=self.notes_file)
        self.assertEqual([c[1] for c in self.calls() if c[0] == "release"], ["create", "upload"])
        self.assertTrue(json.loads((self.base / "gh-state.json").read_text())["draft"])

    def test_malformed_manifest_objects_rejected(self):
        for value in ([], {"repository": REPO, "version": "1.2.3", "tag": "v1.2.3", "schemaVersion": 1,
                          "pluginId": tool.PLUGIN_ID, "asset": []}):
            self.manifest.write_text(json.dumps(value))
            with self.subTest(value=value), self.assertRaises(tool.ReleaseError):
                tool.verify(self.asset, self.manifest, REPO)

    def test_encrypted_zip_flag_rejected(self):
        data = bytearray(self.asset.read_bytes())
        local = data.index(b"PK\x03\x04")
        central = data.index(b"PK\x01\x02")
        for position in (local + 6, central + 8):
            flags = int.from_bytes(data[position:position + 2], "little") | 1
            data[position:position + 2] = flags.to_bytes(2, "little")
        self.asset.write_bytes(data)
        self.refresh_hash()
        with self.assertRaisesRegex(tool.ReleaseError, "encrypted"):
            tool.verify(self.asset, self.manifest, REPO)

    def test_missing_or_wrong_local_tag_never_publish(self):
        self.git("tag", "-d", "v1.2.3")
        with self.assertRaises(tool.ReleaseError):
            tool.publish(self.root, REPO, self.asset, self.manifest, notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])

    def test_source_must_be_committed_at_head(self):
        path = self.root / tool.PREFIX / "plugin_auto_update.py"
        path.write_text("uncommitted source\n")
        built = tool.build(self.root, REPO, self.base / "dirty-out")
        with self.assertRaisesRegex(tool.ReleaseError, "dirty or untracked"):
            tool.publish(self.root, REPO, Path(built["zip"]), Path(built["manifest"]), True, REPO + "/v1.2.3",
                         notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])

    def test_crlf_checkout_is_rejected_with_line_ending_hint(self):
        # Windows 旧检出（autocrlf）：git 视为干净、清洗后 OID 等于 HEAD，但发布包会装进
        # CRLF 字节，同一 tag 跨平台产物不同。须逐字节拦下并提示重新检出。
        self.git("config", "core.autocrlf", "true")
        self.git("rm", "--cached", "-r", "-q", ".")
        self.git("reset", "--quiet", "--hard")
        self.assertIn(b"\r\n", (self.root / tool.PREFIX / "token_rate.py").read_bytes())
        self.assertEqual(self.git("status", "--porcelain"), "")
        built = tool.build(self.root, REPO, self.base / "crlf-out")
        with self.assertRaisesRegex(tool.ReleaseError, "line endings differ from HEAD"):
            tool.publish(self.root, REPO, Path(built["zip"]), Path(built["manifest"]), True, REPO + "/v1.2.3",
                         notes_file=self.notes_file)
        self.assertEqual(self.calls(), [])

    def test_publish_postcondition_checked(self):
        with mock.patch.dict(os.environ, {"STUB_MODE": "badpublish"}):
            with self.assertRaisesRegex(tool.ReleaseError, "published release state"):
                tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                             notes_file=self.notes_file)

    def test_cli_publish_requires_notes_file_even_for_dry_run(self):
        for mode in ([], ["--dry-run"], ["--publish", "--confirm", REPO + "/v1.2.3"]):
            stderr = __import__("io").StringIO()
            with self.subTest(mode=mode), contextlib.redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as error:
                    tool.main(["publish", "--root", str(self.root), "--repo", REPO,
                               "--zip", str(self.asset), "--manifest", str(self.manifest), *mode])
            self.assertEqual(error.exception.code, 2)
            self.assertIn("--notes-file", stderr.getvalue())
        self.assertEqual(self.calls(), [])

    def test_cli_notes_file_and_complete_dry_run_body(self):
        for mode in ([], ["--dry-run"]):
            stdout = __import__("io").StringIO()
            with self.subTest(mode=mode), contextlib.redirect_stdout(stdout):
                code = tool.main(["publish", "--root", str(self.root), "--repo", REPO,
                                  "--zip", str(self.asset), "--manifest", str(self.manifest),
                                  "--notes-file", str(self.notes_file), *mode])
            self.assertEqual(code, 0)
            plan = json.loads(stdout.getvalue())
            self.assertTrue(plan["dryRun"])
            self.assertEqual(plan["notesFile"], str(self.notes_file))
            self.assertEqual(plan["notes"], self.notes)
            self.assertEqual(plan["commands"][0][-2:], ["--notes-file", str(self.notes_file)])
        self.assert_no_publish()

    def test_cli_publish_passes_notes_file_and_approvals(self):
        with contextlib.redirect_stdout(__import__("io").StringIO()):
            code = tool.main(["publish", "--root", str(self.root), "--repo", REPO,
                              "--zip", str(self.asset), "--manifest", str(self.manifest),
                              "--notes-file", str(self.notes_file), "--publish", "--confirm", REPO + "/v1.2.3"])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads((self.base / "gh-state.json").read_text())["body"], self.notes)

    def test_cli_build_and_verify_do_not_require_notes_file(self):
        for args in (["build", "--out", str(self.base / "cli-out")],
                     ["verify", "--zip", str(self.asset), "--manifest", str(self.manifest)]):
            with self.subTest(command=args[0]), contextlib.redirect_stdout(__import__("io").StringIO()):
                self.assertEqual(tool.main([*args, "--root", str(self.root), "--repo", REPO]), 0)
        self.assertEqual(self.calls(), [])

    def test_cli_failure_reports_nonzero_without_side_effect(self):
        with contextlib.redirect_stderr(__import__("io").StringIO()):
            code = tool.main(["publish", "--root", str(self.root), "--repo", REPO,
                              "--zip", str(self.asset), "--manifest", str(self.manifest),
                              "--notes-file", str(self.notes_file), "--publish"])
        self.assertEqual(code, 1)
        self.assertEqual(self.calls(), [])

    def gitcode_stub(self, token_sentinel, *, existing=False, zip_host="gitcode.com", fail=None,
                     anonymous_status=None, token_status=None, fresh_create=False, toctou=False,
                     post_error=None, foreign_attach=False, foreign_body=False,
                     malformed_assets=False, foreign_name=False):
        # Fake GitCode API/OBS/download surface; records calls and never touches the network.
        # anonymous_status / token_status: the HTTP status every call without / with a token
        # gets, answered with GitCode's real error body (429 = the anonymous pool is exhausted).
        # fresh_create: POST 创建响应按真实新发布返回——GitCode 新建即带 4 个平台自动源码归档
        # （type=source，v1.5.45 首发 2027-01-03 实测），name／body 回显本次写入的值；
        # foreign_attach / foreign_body / malformed_assets / foreign_name：在 fresh_create 响应里混入一条
        # 上传附件／把正文换成别人的／把 assets 换成非列表／把 name 换成别的；
        # toctou: 两次查询之间同名 Release 出现——GET 恒 404，POST 原样返回既有发布（带附件）；
        # post_error: 仅在 POST 时抛出（创建超时/网络错误），lookup 照常走到。
        state = {"created": [], "puts": [], "release": None, "anonymous": []}
        tag, git_repo = "v1.2.3", "tanranran/zcode-token-usage-statusbar"
        zip_name, manifest_name = self.asset.name, self.manifest.name
        # 两份油猴脚本由 publish 现建；同一份源码的构建是确定性的，先建一份当远端回读的字节源
        userscripts = tool.build_userscripts(self.root, self.base / "gitcode-expected")
        files = {zip_name: self.asset.read_bytes(), manifest_name: self.manifest.read_bytes(),
                 **{path.name: path.read_bytes() for path in userscripts}}

        def refresh():
            state["release"] = {"tag_name": tag, "html_url": f"https://gitcode.com/{git_repo}/releases/tag/{tag}",
                                "assets": [{"name": name, "browser_download_url":
                                            f"https://{zip_host}/{git_repo}/releases/download/{tag}/{name}"}
                                           for name in files]}

        if existing:
            refresh()

        def fake_api(path, token=None, query=None, method="GET", body=None, headers=None, timeout=120):
            if fail:
                raise fail
            self.assertEqual(path.startswith("/repos/" + git_repo + "/"), True, path)
            if not token:
                state["anonymous"].append(method + " " + path)
            limited = token_status if token else anonymous_status
            if limited is not None:
                message = ("%d The number of times the user invokes this API is too large. "
                           "Threshold: 10W times per user per hour. Limited account:p_repoRobot."
                           % limited if limited == 429 else "%d rejected" % limited)
                return limited, json.dumps({"error_code": limited, "error_message": message}).encode()
            self.assertEqual(token, token_sentinel)
            if path.endswith("/releases/tags/" + tag) and method == "GET":
                if toctou:
                    return 404, b"{}"
                return (200, json.dumps(state["release"]).encode()) if state["release"] else (404, b"{}")
            if path.endswith("/releases") and method == "POST":
                if post_error is not None:
                    raise post_error
                payload = json.loads(body)
                self.assertEqual(payload["tag_name"], tag)
                self.assertIn("更新说明", payload["body"])
                if toctou and state["release"]:
                    # POST 时同名 Release 已存在：GitCode 把既有发布（带附件）原样返回
                    return 200, json.dumps(state["release"]).encode()
                state["created"].append(payload["tag_name"])
                refresh()
                if fresh_create:
                    platform_archives = [
                        {"name": f"{tag}.{ext}", "type": "source",
                         "browser_download_url": f"https://raw.gitcode.com/{git_repo}/archive/refs/heads/{tag}.{ext}"}
                        for ext in ("zip", "tar.gz", "tar.bz2", "tar")]
                    if foreign_attach:
                        platform_archives.append({"name": "foreign.zip", "type": "attach",
                                                  "browser_download_url": f"https://gitcode.com/{git_repo}/foreign.zip"})
                    created = dict(state["release"], assets=platform_archives, name=payload["name"],
                                   body="someone else's release" if foreign_body else payload["body"])
                    if malformed_assets:
                        created["assets"] = {"unexpected": "shape"}
                    if foreign_name:
                        created["name"] = "someone-elses-name"
                    return 201, json.dumps(created).encode()
                return 201, json.dumps(state["release"]).encode()
            if path.endswith("/upload_url") and method == "GET":
                name = query["file_name"]
                return 200, json.dumps({"url": f"https://obs.example.invalid/put/{name}",
                                        "headers": {"x-obs-acl": "public-read",
                                                    "Content-Type": "application/zip"}}).encode()
            raise AssertionError("unexpected gitcode api call: " + path)

        def fake_put(request, timeout=None):
            url = request.full_url
            self.assertTrue(url.startswith("https://obs.example.invalid/put/"))
            state["puts"].append({"name": url.rsplit("/", 1)[-1], "data": request.data,
                                  "headers": dict(request.header_items())})

            class Response(contextlib.AbstractContextManager):
                status = 200

                def __enter__(self):
                    return self

                def __exit__(self, *args):
                    return False

            return Response()

        def fake_download(url, hops, timeout=120):
            name = url.rsplit("/", 1)[-1]
            hops.append("https://assets.gitcode.com/example-hop")
            return files[name], url

        return state, fake_api, fake_put, fake_download

    def run_gitcode_publish(self, *, approved=True, existing=False, zip_host="gitcode.com",
                            fail=None, token="SECRET-GITCODE-TOKEN", anonymous_status=None,
                            token_status=None, create_only=False, fresh_create=False,
                            toctou=False, post_error=None, foreign_attach=False, foreign_body=False,
                            malformed_assets=False, foreign_name=False):
        sentinel = token
        state, fake_api, fake_put, fake_download = self.gitcode_stub(
            sentinel, existing=existing, zip_host=zip_host, fail=fail,
            anonymous_status=anonymous_status, token_status=token_status,
            fresh_create=fresh_create, toctou=toctou, post_error=post_error,
            foreign_attach=foreign_attach, foreign_body=foreign_body,
            malformed_assets=malformed_assets, foreign_name=foreign_name)
        self.gitcode_state = state  # readable by tests that expect publish() to raise
        put_patch = mock.patch.object(tool.urllib.request, "urlopen", side_effect=fake_put)
        env = {"GITCODE_TOKEN": token}
        if create_only:
            env["RAXBOX_RELEASE_CREATE_ONLY"] = "1"
        with mock.patch.dict(os.environ, env), \
                mock.patch.object(tool, "gitcode_api", side_effect=fake_api), \
                mock.patch.object(tool, "download_traced", side_effect=fake_download), \
                put_patch:
            plan = tool.publish(self.root, REPO, self.asset, self.manifest, approved,
                                REPO + "/v1.2.3", notes_file=self.notes_file,
                                gitcode_repo="tanranran/zcode-token-usage-statusbar")
        return plan, state

    def test_gitcode_mirror_creates_release_uploads_and_writes_catalog(self):
        plan, state = self.run_gitcode_publish()
        self.assertFalse(plan["dryRun"])
        self.assertEqual(state["created"], ["v1.2.3"])
        self.assertEqual(sorted(entry["name"] for entry in state["puts"]),
                         sorted([self.asset.name, self.manifest.name, *tool.USCRIPT_NAMES]))
        origins = {path.name: path for path in (self.asset, self.manifest,
                                                *(self.manifest.parent / name for name in tool.USCRIPT_NAMES))}
        self.assertEqual(len(origins), len(state["puts"]))
        for entry in state["puts"]:
            self.assertEqual(entry["data"], origins[entry["name"]].read_bytes())
        catalog_path = Path(plan["gitcode"]["catalog"])
        self.assertEqual(catalog_path.resolve(),
                         (self.base / "out" / "marketplace-release-gitcode.json").resolve())
        catalog = json.loads(catalog_path.read_text())
        source = catalog["plugins"][0]["source"]
        self.assertTrue(source["url"].startswith("https://gitcode.com/tanranran/"))
        self.assertTrue(source["url"].endswith("/" + self.asset.name))
        self.assertEqual(source["sha256"], hashlib.sha256(self.asset.read_bytes()).hexdigest())
        self.assertEqual(source["path"], "plugins/" + tool.PLUGIN)
        self.assertIs(source["stripRoot"], False)
        self.assertNotIn("SECRET-GITCODE-TOKEN", json.dumps(plan))

    def test_gitcode_mirror_reuses_existing_release(self):
        plan, state = self.run_gitcode_publish(existing=True)
        self.assertEqual(state["created"], [])
        self.assertEqual(len(state["puts"]), 2 + len(tool.USCRIPT_NAMES))
        self.assertTrue(Path(plan["gitcode"]["catalog"]).exists())

    # ---- R2 发布器专项：create-only 严格新建保护（opt-in RAXBOX_RELEASE_CREATE_ONLY=1）----
    # 未开启时上面的复用测试即默认行为契约：同名 Release 复用并续传，一字不改。

    def test_release_create_only_enables_only_for_exact_one(self):
        # A10 XM8（P2-2）：docstring 承诺「未设置或为任何其他值时与既有默认行为完全一致」——钉住边界。
        saved = {k: os.environ.pop(k, None) for k in ("RAXBOX_RELEASE_CREATE_ONLY",)}
        self.addCleanup(lambda: [os.environ.__setitem__(k, v) if v is not None else os.environ.pop(k, None)
                                 for k, v in saved.items()])
        for value, expected in (("1", True), (" 1 ", True), ("", False), ("0", False), ("true", False),
                                ("yes", False), ("01", False), ("1x", False)):
            if value == "":
                os.environ.pop("RAXBOX_RELEASE_CREATE_ONLY", None)
            else:
                os.environ["RAXBOX_RELEASE_CREATE_ONLY"] = value
            self.assertEqual(tool.release_create_only(), expected, repr(value))

    def test_gitcode_mirror_create_only_refuses_existing_release_without_any_upload(self):
        with self.assertRaisesRegex(tool.ReleaseError, "RAXBOX_RELEASE_CREATE_ONLY is active") as caught:
            self.run_gitcode_publish(existing=True, create_only=True)
        self.assertIn(self.asset.name, str(caught.exception), "拒绝信息须列出既有附件名")
        self.assertEqual(self.gitcode_state["created"], [])
        self.assertEqual(self.gitcode_state["puts"], [])
        self.assertFalse((self.base / "out" / "marketplace-release-gitcode.json").exists())

    def test_gitcode_mirror_create_only_rejects_release_appearing_between_lookup_and_post(self):
        # 两次查询之间同名 Release 出现：lookup 404 → POST 时 GitCode 返回既有发布（带附件）
        # → 无法判定归属，拒绝且一个字节都不上传。
        with self.assertRaisesRegex(tool.ReleaseError, "ownership cannot be established"):
            self.run_gitcode_publish(existing=True, create_only=True, toctou=True)
        self.assertEqual(self.gitcode_state["puts"], [])
        self.assertFalse((self.base / "out" / "marketplace-release-gitcode.json").exists())

    def test_gitcode_mirror_create_only_still_publishes_a_freshly_created_release(self):
        # 新建响应带 4 个平台自动源码归档（type=source）与本次写入的 name／body——那是刚新建的
        # 发布，不是既有发布：严格模式照常上传四件并生成清单（v1.5.45 首发被误拒的真实形状）。
        plan, state = self.run_gitcode_publish(create_only=True, fresh_create=True)
        self.assertEqual(state["created"], ["v1.2.3"])
        self.assertEqual(len(state["puts"]), 2 + len(tool.USCRIPT_NAMES))
        self.assertIs(plan["gitcode"]["createOnly"], True)
        self.assertTrue(Path(plan["gitcode"]["catalog"]).exists())

    def test_gitcode_mirror_create_only_rejects_created_release_carrying_an_uploaded_attachment(self):
        # 新建响应里除平台归档外还有一条上传附件（type=attach）：归属无法确认，一字节都不上传。
        with self.assertRaisesRegex(tool.ReleaseError, "already carries uploaded assets"):
            self.run_gitcode_publish(create_only=True, fresh_create=True, foreign_attach=True)
        self.assertEqual(self.gitcode_state["puts"], [])
        self.assertFalse((self.base / "out" / "marketplace-release-gitcode.json").exists())

    def test_gitcode_mirror_create_only_rejects_created_release_whose_body_is_not_ours(self):
        # 新建响应只剩平台归档、但正文不是本次写入的说明：视为他人刚建的发布，拒绝上传。
        with self.assertRaisesRegex(tool.ReleaseError, "name/body are not ours"):
            self.run_gitcode_publish(create_only=True, fresh_create=True, foreign_body=True)
        self.assertEqual(self.gitcode_state["puts"], [])
        self.assertFalse((self.base / "out" / "marketplace-release-gitcode.json").exists())

    def test_gitcode_mirror_create_only_rejects_created_release_whose_name_is_not_the_tag(self):
        with self.assertRaisesRegex(tool.ReleaseError, "name/body are not ours"):
            self.run_gitcode_publish(create_only=True, fresh_create=True, foreign_name=True)
        self.assertEqual(self.gitcode_state["puts"], [])
        self.assertFalse((self.base / "out" / "marketplace-release-gitcode.json").exists())

    def test_gitcode_mirror_create_only_rejects_created_release_with_malformed_assets(self):
        # assets 不是列表：归属无法判定，fail-closed 拒绝。
        with self.assertRaisesRegex(tool.ReleaseError, "malformed asset list"):
            self.run_gitcode_publish(create_only=True, fresh_create=True, malformed_assets=True)
        self.assertEqual(self.gitcode_state["puts"], [])
        self.assertFalse((self.base / "out" / "marketplace-release-gitcode.json").exists())

    def test_gitcode_mirror_create_only_post_timeout_uploads_nothing(self):
        # 真实链路里 gitcode_api 把超时/URLError 翻成 ReleaseError（不漏 token）；
        # mock 以同一形态注入，验证 POST 创建失败后不进入上传循环。
        timeout = tool.ReleaseError("gitcode api POST /repos/tanranran/zcode-token-usage-statusbar/releases failed: timed out")
        with self.assertRaisesRegex(tool.ReleaseError, "gitcode api POST"):
            self.run_gitcode_publish(create_only=True, post_error=timeout)
        self.assertEqual(self.gitcode_state["created"], [])
        self.assertEqual(self.gitcode_state["puts"], [])

    def test_gitcode_mirror_create_only_records_the_guard_in_the_dry_run_plan(self):
        plan, _ = self.run_gitcode_publish(approved=False, create_only=True)
        self.assertTrue(plan["dryRun"])
        self.assertIs(plan["gitcode"]["createOnly"], True)
        default_plan, _ = self.run_gitcode_publish(approved=False)
        self.assertNotIn("createOnly", default_plan["gitcode"], "默认预演输出与既有计划字段一致")

    def test_gitcode_mirror_insufficient_token_fails_at_lookup_before_any_write(self):
        with self.assertRaisesRegex(tool.ReleaseError, "gitcode release lookup -> HTTP 403"):
            self.run_gitcode_publish(token_status=403)
        self.assertEqual(self.gitcode_state["anonymous"], [])
        self.assertEqual(self.gitcode_state["created"], [])
        self.assertEqual(self.gitcode_state["puts"], [])

    # ---- GitCode Release 镜像的接口鉴权----

    def test_gitcode_mirror_lookup_carries_token_when_anonymous_pool_is_limited(self):
        # The release lookups used to go out anonymously and drew on GitCode's shared
        # robot-account pool; at HTTP 429 the mirror step failed after the GitHub release
        # was already public. One publish per test: the fake GitHub side keeps its state.
        plan, state = self.run_gitcode_publish(anonymous_status=429)
        self.assertEqual(state["anonymous"], [])
        self.assertEqual(state["created"], ["v1.2.3"])
        self.assertEqual(len(state["puts"]), 2 + len(tool.USCRIPT_NAMES))
        self.assertTrue(Path(plan["gitcode"]["catalog"]).exists())

    def test_gitcode_mirror_reread_carries_token_when_anonymous_pool_is_limited(self):
        # The mirror already has the release: the lookup answers 200 and the reread after
        # the uploads is the other call that used to go out anonymously.
        plan, state = self.run_gitcode_publish(existing=True, anonymous_status=429)
        self.assertEqual(state["anonymous"], [])
        self.assertEqual(state["created"], [])
        self.assertEqual(len(state["puts"]), 2 + len(tool.USCRIPT_NAMES))
        self.assertTrue(Path(plan["gitcode"]["catalog"]).exists())

    def test_gitcode_mirror_rejected_token_fails_at_lookup_before_any_write(self):
        with self.assertRaisesRegex(tool.ReleaseError, "gitcode release lookup -> HTTP 401"):
            self.run_gitcode_publish(token_status=401)
        self.assertEqual(self.gitcode_state["anonymous"], [])
        self.assertEqual(self.gitcode_state["created"], [])
        self.assertEqual(self.gitcode_state["puts"], [])

    def test_gitcode_mirror_dry_run_only_plans(self):
        plan, state = self.run_gitcode_publish(approved=False)
        self.assertTrue(plan["dryRun"])
        self.assertEqual(state, {"created": [], "puts": [], "release": None, "anonymous": []})
        self.assertIn("upload", " ".join(plan["gitcode"]["steps"]))
        self.assertFalse(Path(self.base / "out" / "marketplace-release-gitcode.json").exists())

    def test_gitcode_mirror_requires_token_before_github_publish(self):
        with self.assertRaisesRegex(tool.ReleaseError, "GITCODE_TOKEN"), \
                mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("GITCODE_TOKEN", None)
            tool.publish(self.root, REPO, self.asset, self.manifest, True, REPO + "/v1.2.3",
                         notes_file=self.notes_file,
                         gitcode_repo="tanranran/zcode-token-usage-statusbar")
        self.assert_no_publish()

    def test_gitcode_mirror_unexpected_asset_host_fails_closed(self):
        with self.assertRaisesRegex(tool.ReleaseError, "unexpected GitCode asset host"):
            self.run_gitcode_publish(zip_host="obs.mirror.example.invalid")
        catalog = self.base / "out" / "marketplace-release-gitcode.json"
        self.assertFalse(catalog.exists())

    def test_gitcode_api_errors_never_leak_token(self):
        sentinel = "SECRET-GITCODE-TOKEN"
        fail = tool.ReleaseError("gitcode release create -> HTTP 500")
        with self.assertRaisesRegex(tool.ReleaseError, "HTTP 500") as caught:
            self.run_gitcode_publish(fail=fail)
        self.assertNotIn(sentinel, str(caught.exception))

    # ---- 渠道分支精简与重建对账----

    def published(self):
        out = self.base / "out"
        return out / self._asset_name, out / "release-manifest.json", out / "marketplace-release.json"

    def rebuilt(self, name, alter=None):
        """把已构建的包换成另一种压缩方式重写：字节不同、成员内容相同；alter 可改写一个成员。"""
        asset, manifest_path, _ = self.published()
        manifest = json.loads(manifest_path.read_text())
        target = self.base / name
        target.mkdir()
        with zipfile.ZipFile(asset) as original, zipfile.ZipFile(
                target / self._asset_name, "w", zipfile.ZIP_DEFLATED) as rebuilt_zip:
            for member in original.infolist():
                method = (zipfile.ZIP_DEFLATED if member.compress_type == zipfile.ZIP_STORED
                          else zipfile.ZIP_STORED)
                info = zipfile.ZipInfo(member.filename, date_time=(1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = member.external_attr
                content = original.read(member)
                rebuilt_zip.writestr(info, alter(member.filename, content) if alter else content,
                                     compress_type=method)
        payload = (target / self._asset_name).read_bytes()
        manifest["asset"].update(size=len(payload), sha256=hashlib.sha256(payload).hexdigest())
        (target / "release-manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
        return target / self._asset_name, target / "release-manifest.json"

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, stderr=subprocess.PIPE).decode()

    def gitcode_catalog(self):
        """线上 plugin-releases-gitcode 清单形状：下载 URL 在 gitcode.com 镜像仓库上，icon 仍是
        jsDelivr 的 GitHub 路径——两分支清单刻意不同，互换在 channel_commit 必须被拒（I11）。"""
        _, _, catalog_path = self.published()
        catalog = json.loads(catalog_path.read_text())
        source = catalog["plugins"][0]["source"]
        source["url"] = ("https://gitcode.com/tanranran/" + tool.PLUGIN +
                         "/releases/download/v1.2.3/" + self._asset_name)
        path = self.base / "marketplace-release-gitcode.json"
        path.write_text(json.dumps(catalog, indent=2, sort_keys=True) + "\n")
        return path

    def test_reconcile_passes_when_the_rebuild_is_byte_identical(self):
        asset, manifest_path, catalog_path = self.published()
        out = self.base / "reconciled.json"
        result = tool.reconcile(REPO, asset, manifest_path, asset, manifest_path, out)
        self.assertTrue(result["byteIdentical"])
        self.assertEqual(result["sha256"], json.loads(manifest_path.read_text())["asset"]["sha256"])
        self.assertEqual(out.read_bytes(), catalog_path.read_bytes(), "再生清单与 build 输出逐字节一致")

    def test_reconcile_accepts_same_contents_packaged_with_different_bytes(self):
        asset, manifest_path, catalog_path = self.published()
        rebuilt_asset, rebuilt_manifest = self.rebuilt("rebuilt")
        self.assertNotEqual(rebuilt_asset.read_bytes(), asset.read_bytes())
        out = self.base / "reconciled.json"
        result = tool.reconcile(REPO, rebuilt_asset, rebuilt_manifest, asset, manifest_path, out)
        self.assertFalse(result["byteIdentical"])
        self.assertNotEqual(result["rebuiltSha256"], result["sha256"])
        self.assertEqual(result["sha256"], json.loads(manifest_path.read_text())["asset"]["sha256"],
                         "清单必须指向线上托管的那份包")
        self.assertEqual(out.read_bytes(), catalog_path.read_bytes())

    def test_reconcile_rejects_content_drift_and_writes_no_catalog(self):
        asset, manifest_path, _ = self.published()
        rebuilt_asset, rebuilt_manifest = self.rebuilt(
            "rebuilt", alter=lambda name, content: b"tampered\n" if name == "LICENSE" else content)
        out = self.base / "reconciled.json"
        with self.assertRaisesRegex(tool.ReleaseError, "differs from the published release"):
            tool.reconcile(REPO, rebuilt_asset, rebuilt_manifest, asset, manifest_path, out)
        self.assertFalse(out.exists())

    def test_reconcile_requires_both_sides_to_verify(self):
        asset, manifest_path, _ = self.published()
        forged = self.base / "forged"
        forged.mkdir()
        shutil.copyfile(asset, forged / self._asset_name)
        manifest = json.loads(manifest_path.read_text())
        manifest["pluginId"] = "someone-else@evil"
        (forged / "release-manifest.json").write_text(json.dumps(manifest))
        out = self.base / "reconciled.json"
        with self.assertRaisesRegex(tool.ReleaseError, "identity disagrees"):
            tool.reconcile(REPO, forged / self._asset_name, forged / "release-manifest.json",
                           asset, manifest_path, out)
        self.assertFalse(out.exists())

    def test_channel_commit_refuses_an_orphan_commit_by_default(self):
        # 市场克隆按快进跟进渠道分支：孤儿 tip 让它们静默卡在旧清单（issue #497）。
        _, _, catalog_path = self.published()
        objects = self.git("count-objects", "-v")
        with self.assertRaisesRegex(tool.ReleaseError, "issue #497"):
            tool.channel_commit(self.root, catalog_path, "1.2.3")
        self.assertEqual(self.git("count-objects", "-v"), objects, "被拒的孤儿请求不留下任何对象")

    def test_channel_commit_rejects_parent_and_orphan_together(self):
        _, _, catalog_path = self.published()
        with self.assertRaisesRegex(tool.ReleaseError, "mutually exclusive"):
            tool.channel_commit(self.root, catalog_path, "1.2.3", parent="HEAD", orphan=True)

    def test_channel_commit_creates_a_minimal_orphan_commit_without_touching_the_worktree(self):
        _, _, catalog_path = self.published()
        before = (self.git("status", "--porcelain"), self.git("rev-parse", "HEAD"),
                  self.git("for-each-ref"), self.git("count-objects", "-v"))
        result = tool.channel_commit(self.root, catalog_path, "1.2.3", orphan=True)
        after = (self.git("status", "--porcelain"), self.git("rev-parse", "HEAD"),
                 self.git("for-each-ref"), self.git("count-objects", "-v"))
        self.assertEqual(result["files"], ["LICENSE", "marketplace.json"])
        self.assertIsNone(result["parent"])
        tree = self.git("ls-tree", result["commit"]).splitlines()
        self.assertEqual([line.split("\t")[1] for line in tree], ["LICENSE", "marketplace.json"])
        self.assertEqual(subprocess.check_output(["git", "show", result["commit"] + ":marketplace.json"],
                                                 cwd=self.root), catalog_path.read_bytes())
        self.assertEqual(subprocess.check_output(["git", "show", result["commit"] + ":LICENSE"],
                                                 cwd=self.root), (self.root / "LICENSE").read_bytes())
        self.assertEqual(self.git("rev-list", "--count", result["commit"]).strip(), "1")
        self.assertEqual(after[:3], before[:3], "工作区、HEAD 与引用都不变")
        self.assertNotEqual(after[3], before[3], "只往对象库写入新对象")
        self.assertIn("更新渠道清单 1.2.3", self.git("log", "-1", "--format=%B", result["commit"]))

    def test_channel_commit_with_parent_builds_a_fast_forward_commit(self):
        # R2 对账后 --parent 的父提交必须是渠道形清单（含 url 源）：真实流程里 parent 取自
        # 渠道分支 tip，这里先用孤儿提交造一个同渠道父，再在其上快进。
        _, _, catalog_path = self.published()
        base_commit = tool.channel_commit(self.root, catalog_path, "1.2.3", orphan=True)["commit"]
        result = tool.channel_commit(self.root, catalog_path, "1.2.3", parent=base_commit)
        self.assertEqual(result["parent"], base_commit)
        self.assertEqual(self.git("rev-list", "--count", result["commit"]).strip(), "2")
        self.assertEqual(self.git("rev-parse", result["commit"] + "^").strip(), base_commit)
        self.assertEqual([line.split("\t")[1] for line in self.git("ls-tree", result["commit"]).splitlines()],
                         ["LICENSE", "marketplace.json"], "精简分支上每次都是只有这两个文件")

    def test_channel_commit_rejects_catalogs_it_cannot_trust(self):
        _, _, catalog_path = self.published()
        catalog = json.loads(catalog_path.read_text())
        bad = self.base / "bad.json"
        objects = self.git("count-objects", "-v")
        for label, mutate, version in (
                ("version", lambda c: None, "9.9.9"),
                ("sha256", lambda c: c["plugins"][0]["source"].update(sha256="zz"), "1.2.3"),
                ("url", lambda c: c["plugins"][0]["source"].update(url="http://evil.invalid/x.zip"), "1.2.3"),
                ("plugin", lambda c: c["plugins"][0].update(name="someone-else"), "1.2.3"),
                ("not a catalog", lambda c: c.clear(), "1.2.3")):
            with self.subTest(label=label):
                data = json.loads(json.dumps(catalog))
                mutate(data)
                bad.write_text(json.dumps(data))
                with self.assertRaises(tool.ReleaseError):
                    tool.channel_commit(self.root, bad, version)
        self.assertEqual(self.git("count-objects", "-v"), objects, "被拒的清单不留下任何对象")

    # ---- R2 review P0：channel_commit 完整对账（URL/结构/摘要/icon/互换防护）----

    def test_channel_commit_accepts_both_live_channel_catalog_shapes(self):
        github_catalog = self.published()[2]
        gitcode_catalog = self.gitcode_catalog()
        github = tool.channel_commit(self.root, github_catalog, "1.2.3", orphan=True)
        gitcode = tool.channel_commit(self.root, gitcode_catalog, "1.2.3", orphan=True)
        for result in (github, gitcode):
            self.assertEqual(result["files"], ["LICENSE", "marketplace.json"])
        self.assertNotEqual(github["commit"], gitcode["commit"])

    def test_channel_commit_rejects_swapped_channel_catalogs(self):
        # incidents I11：两分支清单互换必须在写入前被拒——带 parent 时新清单的下载主机
        # 必须与分支既有渠道一致（plugin-releases 只认 github.com，gitcode 分支只认 gitcode）。
        github_catalog = self.published()[2]
        gitcode_catalog = self.gitcode_catalog()
        github_tip = tool.channel_commit(self.root, github_catalog, "1.2.3", orphan=True)["commit"]
        gitcode_tip = tool.channel_commit(self.root, gitcode_catalog, "1.2.3", orphan=True)["commit"]
        objects = self.git("count-objects", "-v")
        with self.assertRaisesRegex(tool.ReleaseError, "must not be swapped"):
            tool.channel_commit(self.root, gitcode_catalog, "1.2.3", parent=github_tip)
        with self.assertRaisesRegex(tool.ReleaseError, "must not be swapped"):
            tool.channel_commit(self.root, github_catalog, "1.2.3", parent=gitcode_tip)
        self.assertEqual(self.git("count-objects", "-v"), objects, "被拒的互换清单不留下任何对象")

    def test_channel_commit_rejects_non_canonical_download_urls(self):
        _, _, catalog_path = self.published()
        catalog = json.loads(catalog_path.read_text())
        bad_urls = (
            ("latest", f"https://github.com/{REPO}/releases/latest/download/{self._asset_name}"),
            ("temporary cdn", f"https://cdn.example.invalid/v1.2.3/{self._asset_name}"),
            ("local source", "file:///tmp/zusage.zip"),
            ("other version", f"https://github.com/{REPO}/releases/download/v9.9.9/{tool.PLUGIN}-v9.9.9.zip"),
            ("other asset", f"https://github.com/{REPO}/releases/download/v1.2.3/other.zip"),
            ("query string", f"https://github.com/{REPO}/releases/download/v1.2.3/{self._asset_name}?x=1"),
            ("no url", ""),
        )
        for label, url in bad_urls:
            with self.subTest(label=label):
                data = json.loads(json.dumps(catalog))
                data["plugins"][0]["source"]["url"] = url
                bad = self.base / "bad-url.json"
                bad.write_text(json.dumps(data))
                with self.assertRaises(tool.ReleaseError):
                    tool.channel_commit(self.root, bad, "1.2.3", orphan=True)

    def test_channel_commit_rejects_source_structure_and_digest_drift(self):
        _, _, catalog_path = self.published()
        catalog = json.loads(catalog_path.read_text())
        expect = catalog["plugins"][0]["source"]["sha256"]
        mutations = (
            ("source kind", lambda s: s.update(source="path")),
            ("archive type", lambda s: s.update(type="tar")),
            ("strip root", lambda s: s.update(stripRoot=True)),
            ("wrong path", lambda s: s.update(path="plugins/someone-else")),
            ("hash format", lambda s: s.update(sha256="zz")),
        )
        for label, mutate in mutations:
            with self.subTest(label=label):
                data = json.loads(json.dumps(catalog))
                mutate(data["plugins"][0]["source"])
                bad = self.base / "bad-source.json"
                bad.write_text(json.dumps(data))
                with self.assertRaises(tool.ReleaseError):
                    tool.channel_commit(self.root, bad, "1.2.3", orphan=True)
        good = self.base / "expected-sha.json"
        good.write_text(json.dumps(catalog))
        committed = tool.channel_commit(self.root, good, "1.2.3", orphan=True, expect_sha256=expect)
        self.assertEqual(committed["files"], ["LICENSE", "marketplace.json"])
        with self.assertRaisesRegex(tool.ReleaseError, "expected release digest"):
            tool.channel_commit(self.root, good, "1.2.3", orphan=True, expect_sha256="0" * 64)

    def test_channel_commit_rejects_foreign_or_missing_icon(self):
        _, _, catalog_path = self.published()
        catalog = json.loads(catalog_path.read_text())
        mutations = (
            ("missing", lambda e: e.pop("icon", None)),
            ("other repo", lambda e: e.update(
                icon="https://cdn.jsdelivr.net/gh/ByteRax/someone-else@main/docs/promo/icon.webp")),
            ("not jsdelivr", lambda e: e.update(
                icon=f"https://github.com/{REPO}/raw/main/docs/promo/icon.webp")),
            ("wrong path", lambda e: e.update(
                icon=f"https://cdn.jsdelivr.net/gh/{REPO}@main/docs/other.webp")),
        )
        for label, mutate in mutations:
            with self.subTest(label=label):
                data = json.loads(json.dumps(catalog))
                mutate(data["plugins"][0])
                bad = self.base / "bad-icon.json"
                bad.write_text(json.dumps(data))
                with self.assertRaises(tool.ReleaseError):
                    tool.channel_commit(self.root, bad, "1.2.3", orphan=True)

    def test_reconcile_and_channel_commit_cli_print_json(self):
        asset, manifest_path, catalog_path = self.published()
        out, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(errors):
            code = tool.main(["reconcile", "--repo", REPO, "--zip", str(asset), "--manifest", str(manifest_path),
                              "--published-zip", str(asset), "--published-manifest", str(manifest_path),
                              "--catalog-out", str(self.base / "cli.json")])
            committed = tool.main(["channel-commit", "--root", str(self.root), "--catalog", str(catalog_path),
                                   "--version", "1.2.3", "--orphan"])
            rejected = tool.main(["channel-commit", "--root", str(self.root), "--catalog", str(catalog_path),
                                  "--version", "9.9.9", "--orphan"])
        self.assertEqual((code, committed, rejected), (0, 0, 1))
        # 输出是多行缩进 JSON：按对象逐个解码
        text, reports = out.getvalue().lstrip(), []
        while text:
            report, end = json.JSONDecoder().raw_decode(text)
            reports.append(report)
            text = text[end:].lstrip()
        self.assertEqual([sorted(report) for report in reports],
                         [["byteIdentical", "catalog", "rebuiltSha256", "sha256", "version"],
                          ["commit", "files", "parent", "tree", "version"]])
        self.assertIn("channel catalog plugin/version disagrees", errors.getvalue())


if __name__ == "__main__":
    unittest.main()
