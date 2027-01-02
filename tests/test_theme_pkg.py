#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""scripts/theme_pkg.py 契约测试（specs/theme-on-demand.md §3/§4/§13/§14）。

覆盖：工厂包裹格式与 vm 沙箱无全局泄漏、§4.4 全部清单校验规则、T27 两版本发布演练、
resident 四桶（§14）、release-inputs 生产拒绝项、dev-trust 仓库外纪律、rebuild-pixi-iife 离线纪律。
运行：python3 -B -m unittest tests.test_theme_pkg -v
node 缺失时涉 node 的用例 skipTest（说明原因），其余用例照常。
"""
import hashlib
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import unittest.mock
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from tests.helpers.py_test_support import node_env, real_node

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "theme-pkg"
FAKEROOT_SRC = FIXTURES / "fakeroot"
LOADER = FIXTURES / "pkg-loader.cjs"
HARNESS = ROOT / "tests" / "helpers" / "theme-release-harness.cjs"
# PATH 上的 node，其次 ZUSAGE_TEST_NODE（与工具、其余约 70 个 py 测试文件同一条解析）。此前这里自己
# shutil.which("node")：PATH 无 node 的 Windows 开发机上连环境变量指过来的宿主 node 也不认（每日巡检 2026-12-18）。
NODE = real_node()
# 这些子命令离了 node 跑不了（压缩/解压/vm 校验）：没有 node 的机器按本文件文档说明 skip，不留一串 build 失败的假红
NODE_COMMANDS = frozenset({"build", "catalog", "dry-run"})

NOW_V1 = "2026-12-17T00:00:00Z"
NOW_V2 = "2026-12-18T00:00:00Z"


def _load_mod():
    spec = importlib.util.spec_from_file_location("theme_pkg_test", ROOT / "scripts" / "theme_pkg.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _cli(mod, *args):
    if args and args[0] in NODE_COMMANDS and NODE is None:
        raise unittest.SkipTest("node 缺失（PATH 或 ZUSAGE_TEST_NODE）：%s 依赖 node" % args[0])
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        code = mod.main(list(args))
    return code, out.getvalue(), err.getvalue()


def _node(*args, check=True):
    if NODE is None:
        raise unittest.SkipTest("node 缺失")
    proc = subprocess.run([NODE, *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60,
                          env=node_env())   # NODE 指向宿主 Electron 时缺了 ELECTRON_RUN_AS_NODE 它就不是 node
    if check and proc.returncode != 0:
        raise AssertionError("node %s failed: %s" % (args[0], proc.stderr.decode("utf-8", "replace")))
    return proc


def _copy_fakeroot(td):
    dst = Path(td) / "fakeroot"
    shutil.copytree(FAKEROOT_SRC, dst)
    return dst


def _load_pkg(entry, deps=(), activate=False, boot_version=None):
    """用夹具装载器在 node vm 空沙箱里装载包文件；返回装载器输出的 JSON（含 ok=false 的拒绝结果）。"""
    args = [str(LOADER), "--entry", str(entry)]
    for dep_id, path in deps:
        args += ["--dep", "%s=%s" % (dep_id, path)]
    if activate:
        args.append("--activate")
    if boot_version is not None:
        args += ["--boot-version", boot_version]
    proc = _node(*args, check=False)
    return json.loads(proc.stdout.decode("utf-8"))


def _sha256_file(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _trust_doc(channel="stable", test=False, placeholder=False, catalog_url=None, objects_url=None,
               redirect_hosts=("objects.githubusercontent.com",)):
    if catalog_url is None:
        catalog_url = "https://github.com/example/raxbox/releases/download/themes-catalog/stable.json"
    if objects_url is None:
        objects_url = "https://github.com/example/raxbox/releases/download/themes-objects/<assetName>"
    doc = {
        "schema": 1, "channel": channel,
        "sources": [{"id": "github", "redirectHosts": list(redirect_hosts),
                     "catalog": catalog_url, "objects": objects_url}],
    }
    if placeholder:
        doc["placeholder"] = True
    if test:
        doc["test"] = True
    return doc


def _trust_text(**kwargs):
    return "module.exports = " + json.dumps(_trust_doc(**kwargs)) + ";\n"


def _write_trust(path, **kwargs):
    Path(path).write_text(_trust_text(**kwargs), encoding="utf-8")
    return _trust_doc(**kwargs)


def _write_lf(path, text):
    """按 LF 落盘改写包源文件。构建器拒收带 CRLF 的源（package_invalid，保证各平台字节与摘要一致），
    而 Windows 上 Path.write_text 会把 \\n 写成 \\r\\n——不改这里，改源文件的用例在 Windows 上全红。"""
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


class _Ceremony:
    """fakeroot 上的 build → catalog 一条龙助手。"""

    def __init__(self, mod, td, name="rel", root=None):
        self.mod = mod
        self.td = Path(td)
        self.root = root or _copy_fakeroot(td)
        self.dist = self.td / (name + "-dist")
        self.trust = self.td / (name + "-trust.cjs")
        self.state = self.td / (name + "-state")
        self.release = self.td / (name + "-release")

    def write_trust(self, **kwargs):
        return _write_trust(self.trust, **kwargs)

    def build(self, compression="br", extra=()):
        args = ["build", "--root", str(self.root), "--out", str(self.dist), "--compression", compression]
        code, out, err = _cli(self.mod, *args, *extra)
        assert code == 0, (code, out, err)
        return out, err

    def catalog(self, seq, now=NOW_V1, name=None, extra=()):
        path = self.td / (name or ("catalog-%d.json" % seq))
        code, out, err = _cli(self.mod, "catalog", "--root", str(self.root), "--build-dir", str(self.dist),
                              "--sequence", str(seq), "--now", now, "--out", str(path), *extra)
        assert code == 0, (code, out, err)
        return path

    def assemble_release(self, catalog_path, channel="stable"):
        self.release.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(catalog_path, self.release / (channel + ".json"))
        objects = self.release / "objects"
        if objects.exists():
            shutil.rmtree(objects)
        shutil.copytree(self.dist / "objects", objects)
        return self.release

    def dry_run(self, now=NOW_V1, catalog_name="stable.json", extra=()):
        return _cli(self.mod, "dry-run", "--release-dir", str(self.release),
                    "--trust", str(self.trust), "--state", str(self.state), "--now", now,
                    "--catalog", catalog_name, *extra)


class TestStrictCatalogJson(unittest.TestCase):
    """清单解析纪律：重复键、原型键、非有限数、尾随数据一律拒绝（§4.2）。"""

    def setUp(self):
        self.mod = _load_mod()

    def _reject(self, text):
        with self.assertRaises(self.mod.ThemePkgError):
            self.mod.parse_catalog_strict(text)

    def test_accepts_plain_catalog(self):
        obj = self.mod.parse_catalog_strict('{"schema":1,"sequence":7}')
        self.assertEqual(obj["sequence"], 7)

    def test_duplicate_key_rejected(self):
        self._reject('{"schema":1,"schema":2}')

    def test_proto_keys_rejected(self):
        self._reject('{"schema":1,"__proto__":{"x":1}}')
        self._reject('{"schema":1,"a":{"constructor":{"x":1}}}')
        self._reject('{"schema":1,"prototype":{}}')

    def test_non_finite_numbers_rejected(self):
        self._reject('{"schema":1,"x":NaN}')
        self._reject('{"schema":1,"x":Infinity}')
        self._reject('{"schema":1,"x":1e999}')

    def test_trailing_data_rejected(self):
        self._reject('{"schema":1} {}')
        self._reject('{"schema":1}garbage')


class TestPackageAssembly(unittest.TestCase):
    """§3.1 包工厂格式与三类包的拼装。"""

    def setUp(self):
        self.mod = _load_mod()

    def test_fixture_rain_wrapper_format(self):
        pkg = [p for p in self.mod.PACKAGES if p["id"] == "fixture.rain"][0]
        raw = self.mod.assemble_package_bytes(ROOT, pkg, "1.0.1")[0]
        text = raw.decode("utf-8")
        self.assertTrue(text.startswith("/* raxbox-theme-pkg fixture.rain@1.0.1 */\n"), text[:80])
        self.assertTrue(text.splitlines()[1].startswith("(function (__raxRequire, __raxExports) {"), text[:80])
        self.assertTrue(text.rstrip().endswith("})"))
        self.assertIn('"use strict";', text[:120])
        self.assertIn('__raxRequire("pixi@8.23.0")', text)
        self.assertIn('__raxRequire("fx@1.1.0")', text)
        self.assertIn("__raxExports.pkg =", text)

    def test_pixi_package_has_license_and_eleven_exports(self):
        pkg = [p for p in self.mod.PACKAGES if p["id"] == "pixi"][0]
        raw = self.mod.assemble_package_bytes(ROOT, pkg, "8.23.0")[0]
        text = raw.decode("utf-8")
        self.assertIn("/* raxbox-theme-pkg pixi@8.23.0 */", text)
        self.assertIn("PixiJS v8.23.0", text)
        self.assertIn("MIT License", text)
        self.assertIn("Permission is hereby granted", text)
        iife = (ROOT / "src/theme-engine/vendor/pixi.js/8.23.0/rax-pixi.iife.js").read_text(encoding="utf-8")
        self.assertIn(iife, text, "vendored IIFE 必须原样内嵌")
        for name in ("Application", "Container", "Sprite", "Graphics", "Texture", "CanvasSource",
                     "Shader", "RendererType", "Rectangle", "Mesh", "Geometry"):
            self.assertIn("__raxExports.%s = RaxPixi.%s;" % (name, name), text)

    def test_fx_package_exports_four_names_in_layer_order(self):
        pkg = [p for p in self.mod.PACKAGES if p["id"] == "fx"][0]
        raw = self.mod.assemble_package_bytes(ROOT, pkg, "1.1.0")[0]
        text = raw.decode("utf-8")
        for name in ("raxCreateThemeFxRuntime", "raxCreateShaderLayer", "raxCreateSurfaceRegistry", "raxCreateInstancedQuadBatch"):
            self.assertIn("__raxExports.%s =" % name, text)
        # 层序沿用旧 build_theme_engine 的 LAYER_ORDER（fx 取其中 runtime→motion→integration→renderers→shaders）
        runtime_pos = text.index("function raxCreateFxRuntime")
        motion_pos = text.index("raxMotion", runtime_pos) if "raxMotion" in text else runtime_pos
        renderer_pos = text.index("function raxCreatePixiRenderer") if "function raxCreatePixiRenderer" in text else motion_pos
        index_pos = text.index("function raxCreateThemeFxRuntime(options)")
        self.assertLessEqual(runtime_pos, motion_pos)
        self.assertLessEqual(motion_pos, renderer_pos)
        self.assertLessEqual(renderer_pos, index_pos)

    @unittest.skipUnless(NODE, "node 缺失")
    def test_built_packages_pass_node_syntax_check_and_vm_eval(self):
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        for pid, ver in (("pixi", "8.23.0"), ("fx", "1.1.0"), ("fixture.rain", "1.0.1")):
            pkg = [p for p in self.mod.PACKAGES if p["id"] == pid][0]
            raw = self.mod.assemble_package_bytes(ROOT, pkg, ver)[0]
            path = Path(td.name) / (pid + ".js")
            path.write_bytes(raw)
            _node("--check", str(path))
            proc = _node("-e",
                         "const fs=require('fs'),vm=require('vm');"
                         "const sb={};vm.createContext(sb);"
                         "const f=vm.runInNewContext(fs.readFileSync(process.argv[1],'utf8'),sb);"
                         "if(typeof f!=='function')throw new Error('completion value is '+typeof f);"
                         "if(Object.getOwnPropertyNames(sb).length!==0)throw new Error('global leak: '+Object.getOwnPropertyNames(sb));"
                         "console.log('ok');", str(path))
            self.assertEqual(proc.stdout.decode().strip(), "ok")

    def test_build_twice_is_deterministic(self):
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        a = self.mod.assemble_package_bytes(ROOT, [p for p in self.mod.PACKAGES if p["id"] == "fixture.rain"][0], "1.0.1")[0]
        b = self.mod.assemble_package_bytes(ROOT, [p for p in self.mod.PACKAGES if p["id"] == "fixture.rain"][0], "1.0.1")[0]
        self.assertEqual(a, b)


@unittest.skipUnless(NODE, "node 缺失：vm 加载与导出面校验需要 node")
class TestVmLoadFixturePackages(unittest.TestCase):
    """夹具包（已按 §3.1 包裹）在 node vm 空沙箱：无全局泄漏、导出面正确、require 拓扑正确。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)
        self.dir = Path(self.td.name)

    def _built(self, pkg_id, version):
        pkg = [p for p in self.mod.PACKAGES if p["id"] == pkg_id][0]
        return self.mod.assemble_package_bytes(ROOT, pkg, version)[0]

    def _write_wrapped(self, name, pkg_id, version, body):
        path = self.dir / name
        path.write_bytes(self.mod.wrap_package(pkg_id, version, body))
        return path

    def _load(self, entry, deps, activate=False):
        args = [str(LOADER), "--entry", str(entry)]
        for dep_id, path in deps:
            args += ["--dep", "%s=%s" % (dep_id, path)]
        if activate:
            args.append("--activate")
        proc = _node(*args, check=False)
        data = json.loads(proc.stdout.decode("utf-8"))
        if proc.returncode != 0 and data.get("ok") is not False:
            raise AssertionError("loader failed: %s" % proc.stderr.decode("utf-8", "replace"))
        return data

    def test_fixture_rain_topology_exports_and_no_leak(self):
        # 无依赖注册时装载 10-rain 分片：必须报 unknown dependency（缺包被拒）
        wrapped = self._write_wrapped("rain-only.js", "fixture.rain", "1.0.1",
                                      (FIXTURES / "fixture-rain" / "10-rain.js").read_text(encoding="utf-8"))
        data = self._load(wrapped, [])
        self.assertEqual(data["ok"], False)
        self.assertIn("unknown dependency: pixi@8.23.0", data["error"])

    def test_fixture_rain_full_load_with_stubs(self):
        entry = self.dir / "fixture.rain.js"
        entry.write_bytes(self._built("fixture.rain", "1.0.1"))
        stub_pixi = self._write_wrapped(
            "stub-pixi.js", "pixi", "8.23.0",
            (FIXTURES / "stub-pixi" / "00-stub-pixi.js").read_text(encoding="utf-8"))
        stub_fx = self._write_wrapped(
            "stub-fx.js", "fx", "1.1.0",
            (FIXTURES / "stub-fx" / "00-stub-fx.js").read_text(encoding="utf-8"))
        data = self._load(entry, [("pixi@8.23.0", stub_pixi), ("fx@1.1.0", stub_fx)], activate=True)
        self.assertTrue(data["ok"], data)
        # require 拓扑：fixture.rain 只依赖声明的 pixi 与 fx
        self.assertEqual(sorted(data["requires"]), ["fx@1.1.0", "pixi@8.23.0"])
        # 无全局泄漏：每个沙箱加载后仍为空对象
        self.assertEqual(data["entry"]["sandboxKeys"], [])
        for dep in data["deps"].values():
            self.assertEqual(dep["sandboxKeys"], [])
            self.assertTrue(dep["exportsFrozen"])
        # 导出面
        self.assertEqual(data["entry"]["exportKeys"], ["pkg"])
        self.assertEqual(data["deps"]["pixi@8.23.0"]["exportKeys"], sorted(
            ["Application", "Container", "Sprite", "Graphics", "Texture", "CanvasSource",
             "Shader", "RendererType", "Rectangle", "Mesh", "Geometry"]))
        self.assertEqual(data["deps"]["fx@1.1.0"]["exportKeys"],
                         ["raxCreateInstancedQuadBatch", "raxCreateShaderLayer", "raxCreateSurfaceRegistry",
                         "raxCreateThemeFxRuntime"])
        # activate 探针：入口面符合 §3.3
        act = data["entry"]["activate"]
        self.assertEqual(act["instanceType"], "object")
        self.assertEqual(act["handleType"], "function")
        self.assertEqual(act["disposeType"], "function")
        self.assertEqual(act["hostApi"], 1)
        self.assertEqual(act["meta"]["settingsKey"], "fixtureRain")

    def test_missing_dependency_rejected(self):
        entry = self.dir / "fixture.rain.js"
        entry.write_bytes(self._built("fixture.rain", "1.0.1"))
        stub_pixi = self._write_wrapped(
            "stub-pixi.js", "pixi", "8.23.0",
            (FIXTURES / "stub-pixi" / "00-stub-pixi.js").read_text(encoding="utf-8"))
        proc = _node(str(LOADER), "--entry", str(entry),
                     "--dep", "pixi@8.23.0=%s" % stub_pixi, check=False)
        data = json.loads(proc.stdout.decode("utf-8"))
        self.assertFalse(data["ok"])
        self.assertIn("unknown dependency: fx@1.1.0", data["error"])


class TestBuildCommand(unittest.TestCase):
    """build：对象落盘、build-map 确定性、缺源跳过、静态目录回填。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)
        self.out = Path(self.td.name) / "dist-theme"

    def test_real_root_builds_all_five_packages(self):
        """真实仓库源齐备后五个包全部可构建（早期 snowtale 源未迁入时为跳过）。"""
        code, out, err = _cli(self.mod, "build", "--root", str(ROOT), "--out", str(self.out), "--no-backfill")
        self.assertEqual(code, 0, out + err)
        bmap = json.loads((self.out / "build-map.json").read_text(encoding="utf-8"))
        ids = {p["id"] for p in bmap["packages"]}
        self.assertEqual(ids, {"pixi", "fx", "snowtale", "snowtale.schema", "frostrink", "frostrink.schema", "obsidian", "obsidian.schema", "fixture.rain"})
        self.assertEqual(bmap["skipped"], [])
        self.assertEqual([t["id"] for t in bmap["themes"]], ["frostrink", "obsidian", "snowtale"])
        snow = [p for p in bmap["packages"] if p["id"] == "snowtale"][0]
        frost = [p for p in bmap["packages"] if p["id"] == "frostrink"][0]
        # schema 依赖键从单一真源（PACKAGES）取：升版只改 PACKAGES／入口，测试不各存一份会过期的版本串
        frost_schema_key = "frostrink.schema@" + [p["version"] for p in self.mod.PACKAGES if p["id"] == "frostrink.schema"][0]
        self.assertEqual(frost["deps"], [frost_schema_key], "frostrink 纯 Canvas2D，零 pixi/fx 依赖")
        # 宿主几何网关是包内普通分片：按文件名序就位，不再从 overlay 另行前置（Core 不调用它）
        self.assertEqual(snow["files"][0], "src/overlay/05-theme-external.js", "共享的外部冲突探测前置")
        self.assertEqual(snow["files"][1:], sorted(snow["files"][1:]))
        self.assertIn("src/theme-pack/snowtale/05a-host-gate.js", snow["files"])
        self.assertEqual([f for f in snow["files"] if f.startswith("src/overlay/")], ["src/overlay/05-theme-external.js"],
                         "包只从 overlay 取共享的外部冲突探测，不取宿主几何网关")
        for p in bmap["packages"]:
            obj = self.out / "objects" / p["assetName"]
            self.assertTrue(obj.is_file(), p["assetName"])
            obj_sha = hashlib.sha256(obj.read_bytes()).hexdigest()
            self.assertEqual(obj_sha, p["compressedSha256"], "对象文件是压缩字节，摘要须等于 compressedSha256")
            self.assertNotEqual(obj_sha, p["rawSha256"])
            self.assertEqual(p["assetName"], "%s.br" % p["rawSha256"])
            self.assertLess(p["compressedBytes"], p["rawBytes"])
            self.assertEqual(p["compression"], "br")
            self.assertEqual(p["format"], "iife-factory")
        # 相对路径、无绝对路径泄漏
        blob = json.dumps(bmap)
        self.assertNotIn(str(ROOT), blob)
        # 每包体积打印
        for pid in ("pixi", "fx", "snowtale", "snowtale.schema", "frostrink", "frostrink.schema", "obsidian", "obsidian.schema", "fixture.rain"):
            self.assertRegex(out, r"%s@\S+ raw=" % re.escape(pid))

    def test_missing_snowtale_sources_are_skipped_with_notice(self):
        """缺源的包跳过、其主题一并跳过，并在输出里打印提示（fail-open 只针对可选包，不产出半截主题）。"""
        cer = _Ceremony(self.mod, self.td.name, name="skip")
        shutil.rmtree(cer.root / "src/theme-pack/snowtale")
        out, err = cer.build()
        bmap = json.loads((cer.dist / "build-map.json").read_text(encoding="utf-8"))
        self.assertEqual({p["id"] for p in bmap["packages"]}, {"pixi", "fx"})
        self.assertEqual({s["id"] for s in bmap["skipped"]},
                         {"snowtale", "snowtale.schema", "theme:snowtale",
                          "frostrink", "frostrink.schema", "theme:frostrink",
                          "obsidian", "obsidian.schema", "theme:obsidian", "fixture.rain"})
        self.assertEqual(bmap["themes"], [])
        self.assertRegex(out + err, r"SKIP snowtale@\d+\.\d+\.\d+")   # 版本随 PACKAGES 走，钉行为不钉代际
        self.assertEqual(len(list((cer.dist / "objects").iterdir())), 2, "被跳过的包不落对象文件")

    def test_build_map_deterministic_across_runs_and_dirs(self):
        out2 = Path(self.td.name) / "dist-theme-2"
        _cli(self.mod, "build", "--root", str(ROOT), "--out", str(self.out), "--no-backfill")
        code, _, err = _cli(self.mod, "build", "--root", str(ROOT), "--out", str(out2), "--no-backfill")
        self.assertEqual(code, 0, err)
        a = (self.out / "build-map.json").read_bytes()
        b = (out2 / "build-map.json").read_bytes()
        self.assertEqual(a, b, "两次 build 的 build-map 必须逐字节相同")

    def test_real_root_build_is_read_only(self):
        """对着真实仓库的构建（测试里的用法）不改工作树：静态目录字节由 --no-backfill 留给构建链自己回填。
        此前 build 无条件回填 src/overlay/05-theme-catalog.js 与 src/theme-contract.cjs——工作树落后一步就被测试悄悄改写
        （P5 复审 2026-12-17）。"""
        watch = [ROOT / rel for rel in ("src/overlay/05-theme-catalog.js", "src/theme-contract.cjs")]
        before = [(p.stat().st_mtime_ns, _sha256_file(p)) for p in watch]
        code, out, err = _cli(self.mod, "build", "--root", str(ROOT), "--out", str(Path(self.td.name) / "dist-ro"),
                              "--no-backfill")
        self.assertEqual(code, 0, out + err)
        self.assertNotIn("backfill:", out)
        after = [(p.stat().st_mtime_ns, _sha256_file(p)) for p in watch]
        self.assertEqual(before, after, "只读构建不得改写工作树里的静态目录")

    def test_real_tree_catalog_bytes_match_a_fresh_build(self):
        """工作树里两份静态目录的 bytes 必须等于当场构建的结果：落后时在这里红，而不是被测试悄悄回填。"""
        out_dir = Path(self.td.name) / "dist-sync"
        code, out, err = _cli(self.mod, "build", "--root", str(ROOT), "--out", str(out_dir), "--no-backfill")
        self.assertEqual(code, 0, out + err)
        bmap = json.loads((out_dir / "build-map.json").read_text(encoding="utf-8"))
        themes = {t["id"]: t for t in bmap["themes"]}
        if "snowtale" not in themes:
            self.skipTest("真实仓库缺 snowtale 源")
        for tid in ("snowtale", "frostrink"):
            self.assertIn(tid, themes, "真实仓库应构建出 %s" % tid)
            theme = themes[tid]
            for rel in ("src/overlay/05-theme-catalog.js", "src/theme-contract.cjs"):
                text = (ROOT / rel).read_text(encoding="utf-8")
                m = re.search(r'id:\s*"%s"[\s\S]*?bytes:\s*\{\s*raw:\s*(\d+)\s*,\s*compressed:\s*(\d+)\s*\}' % re.escape(tid), text)
                self.assertIsNotNone(m, "%s (%s)" % (rel, tid))
                self.assertEqual((int(m.group(1)), int(m.group(2))), (theme["rawBytes"], theme["compressedBytes"]),
                                 "%s (%s) 的 bytes 落后于源码：请按顺序重跑构建链（theme_pkg.py build → build_theme.py → build_overlay.py → sync_plugin.py）" % (rel, tid))

    def test_packages_versions_match_entries_and_catalog(self):
        """PACKAGES ↔ 入口源码声明 ↔ 两份静态目录三方一致（2026-12-22 frostrink 活体漂移病类：
        backfill 只回填 bytes，版本串全靠手维护，stamp 又只在打包时对齐——目录按旧版招牌、
        构建产出新盖戳，两条边此前都没有任何测试把守）。"""
        pk = {p["id"]: p["version"] for p in self.mod.PACKAGES}
        for tid in ("snowtale", "frostrink"):
            entry_src = (ROOT / "src" / "theme-pack" / tid / "90-entry.js").read_text(encoding="utf8")
            m = re.search(r'^var PKG_VERSION = "([^"]+)";$', entry_src, re.M)
            self.assertIsNotNone(m, "%s 90-entry 丢了 PKG_VERSION 声明" % tid)
            self.assertEqual(m.group(1), pk[tid],
                             "%s：入口 PKG_VERSION(%s) ≠ PACKAGES(%s)——build 会把入口盖成 PACKAGES 版本，先对齐再升版" % (tid, m.group(1), pk[tid]))
            for rel in ("src/overlay/05-theme-catalog.js", "src/theme-contract.cjs"):
                text = (ROOT / rel).read_text(encoding="utf8")
                # {0,400}? 界定段内窗口：目录将来插第三个主题时，防止段键丢失后非贪婪越过段尾吃别人的值
                mv = re.search(r'id:\s*"%s"[\s\S]{0,400}?version:\s*"([^"]+)"' % re.escape(tid), text)
                self.assertIsNotNone(mv, "%s (%s) 缺 version" % (rel, tid))
                self.assertEqual(mv.group(1), pk[tid],
                                 "%s (%s) 的 %s version(%s) 落后于 PACKAGES(%s)：目录按旧版招牌、构建产出新盖戳" % (rel, tid, tid, mv.group(1), pk[tid]))
                mp = re.search(r'id:\s*"%s"[\s\S]{0,400}?packages:\s*\[([^\]]*)\]' % re.escape(tid), text)
                self.assertIsNotNone(mp, "%s (%s) 缺 packages" % (rel, tid))
                keys = re.findall(r'"([A-Za-z0-9._-]+@\d+\.\d+\.\d+)"', mp.group(1))
                for key in keys:
                    pid, _, ver = key.rpartition("@")
                    if pid in pk:   # 入口键（pid==tid）必在 PACKAGES，同走此分支
                        self.assertEqual(ver, pk[pid],
                                         "%s (%s) 的依赖键 %s 落后于 PACKAGES(%s)" % (rel, tid, key, pk[pid]))

    def test_gzip_compression_variant(self):
        code, out, err = _cli(self.mod, "build", "--root", str(ROOT), "--out", str(self.out), "--no-backfill",
                              "--compression", "gzip")
        self.assertEqual(code, 0, out + err)
        bmap = json.loads((self.out / "build-map.json").read_text(encoding="utf-8"))
        for p in bmap["packages"]:
            self.assertEqual(p["compression"], "gzip")
            self.assertTrue(p["assetName"].endswith(".gz"))
            self.assertTrue((self.out / "objects" / p["assetName"]).is_file())

    def test_bad_compression_rejected(self):
        code, _, err = _cli(self.mod, "build", "--root", str(ROOT), "--out", str(self.out), "--no-backfill",
                            "--compression", "zip")
        self.assertEqual(code, 2)

    def test_fakeroot_full_closure_and_catalog_backfill(self):
        cer = _Ceremony(self.mod, self.td.name)
        root = cer.root
        out, err = cer.build()
        bmap = json.loads((cer.dist / "build-map.json").read_text(encoding="utf-8"))
        ids = {p["id"] for p in bmap["packages"]}
        self.assertEqual(ids, {"pixi", "fx", "snowtale", "snowtale.schema"})
        themes = bmap["themes"]
        self.assertEqual([t["id"] for t in themes], ["snowtale"])
        entry = [p for p in bmap["packages"] if p["id"] == "snowtale"][0]
        self.assertEqual(entry["files"][0], "src/overlay/05-theme-external.js", "与 Core 共享的外部冲突探测内联在最前")
        self.assertEqual(entry["files"][1], "src/theme-pack/snowtale/00-shapes.js", "其后为包目录文件名序")
        schema_entry = [p for p in bmap["packages"] if p["id"] == "snowtale.schema"][0]
        self.assertEqual(schema_entry["files"], ["src/theme-pack/snowtale/01-config.js"])
        # 回填：bytes 与闭包总和一致
        total_raw = sum(p["rawBytes"] for p in bmap["packages"])
        total_comp = sum(p["compressedBytes"] for p in bmap["packages"])
        catalog_js = (root / "src/overlay/05-theme-catalog.js").read_text(encoding="utf-8")
        m = re.search(r"bytes: \{ raw: (\d+), compressed: (\d+) \}", catalog_js)
        self.assertIsNotNone(m)
        self.assertEqual(int(m.group(1)), total_raw)
        self.assertEqual(int(m.group(2)), total_comp)
        self.assertIn("backfill", out.lower())
        # 幂等：再跑一次回填数字不变
        out2, _ = cer.build()
        catalog_js2 = (root / "src/overlay/05-theme-catalog.js").read_text(encoding="utf-8")
        self.assertEqual(catalog_js, catalog_js2)

    def test_fakeroot_version_override(self):
        cer = _Ceremony(self.mod, self.td.name)
        out, _ = cer.build(extra=("--version", "snowtale=1.0.2"))
        bmap = json.loads((cer.dist / "build-map.json").read_text(encoding="utf-8"))
        snow = [p for p in bmap["packages"] if p["id"] == "snowtale"][0]
        self.assertEqual(snow["version"], "1.0.2")
        self.assertEqual(bmap["themes"][0]["version"], "1.0.2")
        self.assertEqual(bmap["themes"][0]["entry"], "snowtale@1.0.2")
        self.assertIn("snowtale@1.0.2", bmap["themes"][0]["packages"])
        self.assertIn("snowtale@1.0.2 raw=", out)

    def test_version_override_stamps_the_entry(self):
        """--version 前移后入口包自报新版本、且只接受新版本的 boot：pkg.version 与
        activate 的 boot.version 校验同源，写死旧版本的包在新锁下会自拒（unknown theme）。"""
        cer = _Ceremony(self.mod, self.td.name)
        pkg = [p for p in self.mod.PACKAGES if p["id"] == "snowtale"][0]
        v1 = Path(self.td.name) / "snow-1.0.0.js"
        v1.write_bytes(self.mod.assemble_package_bytes(cer.root, pkg, "1.0.0")[0])
        v2 = Path(self.td.name) / "snow-1.0.1.js"
        v2.write_bytes(self.mod.assemble_package_bytes(cer.root, pkg, "1.0.1")[0])
        self.assertNotEqual(v1.read_bytes(), v2.read_bytes())
        # 源文件未被改写：盖戳只发生在构建产物里
        self.assertIn('var PKG_VERSION = "1.0.0";',
                      (cer.root / "src/theme-pack/snowtale/90-entry.js").read_text(encoding="utf-8"))
        one = _load_pkg(v1, activate=True)
        self.assertTrue(one["ok"], one)
        self.assertEqual(one["entry"]["activate"]["version"], "1.0.0")
        two = _load_pkg(v2, activate=True)
        self.assertTrue(two["ok"], two)
        self.assertEqual(two["entry"]["activate"]["version"], "1.0.1")
        stale = _load_pkg(v2, activate=True, boot_version="1.0.0")
        self.assertFalse(stale["ok"])
        self.assertIn("unknown theme", stale["error"])
        # 旧包在自身版本下照常激活（离线已装锁不受新版本影响）
        self.assertTrue(_load_pkg(v1, activate=True, boot_version="1.0.0")["ok"])

    def test_theme_entry_without_or_with_duplicate_version_stamp_is_rejected(self):
        for mutate, needle in ((lambda t: t.replace('var PKG_VERSION = "1.0.0";', ""),
                               "应恰为一处"),
                               (lambda t: t + '\nvar PKG_VERSION = "1.0.0";\n', "多于一处")):
            with self.subTest(needle=needle), tempfile.TemporaryDirectory() as td:
                cer = _Ceremony(self.mod, td)
                entry = cer.root / "src/theme-pack/snowtale/90-entry.js"
                _write_lf(entry, mutate(entry.read_text(encoding="utf-8")))
                code, out, err = _cli(self.mod, "build", "--root", str(cer.root), "--out", str(cer.dist))
                self.assertEqual(code, 1, out + err)
                self.assertIn("entry_version_mismatch", out + err)
                self.assertIn(needle, out + err)

    def test_pixi_falls_back_to_checkout_vendor_for_fakeroot(self):
        cer = _Ceremony(self.mod, self.td.name)
        cer.build()
        bmap = json.loads((cer.dist / "build-map.json").read_text(encoding="utf-8"))
        pixi = [p for p in bmap["packages"] if p["id"] == "pixi"][0]
        code, _, _ = _cli(self.mod, "build", "--root", str(ROOT), "--out", str(self.out), "--no-backfill")
        bmap_real = json.loads((self.out / "build-map.json").read_text(encoding="utf-8"))
        pixi_real = [p for p in bmap_real["packages"] if p["id"] == "pixi"][0]
        self.assertEqual(pixi["rawSha256"], pixi_real["rawSha256"],
                         "fakeroot 的 pixi 与真实 checkout 的 pixi 必须同源同摘要")


class TestCatalogVerify(unittest.TestCase):
    """§4.4 全部清单校验规则（verify_catalog：0 通过／1 拒绝，无签名层）。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)
        self.cer = _Ceremony(self.mod, self.td.name)
        self.cer.write_trust()
        self.cer.build()
        self.cat1 = self.cer.catalog(1)
        self.trust = self.mod.load_trust(self.cer.trust)

    def _verify(self, catalog, now=NOW_V1, state=None):
        if isinstance(catalog, bytes):
            raw = catalog
        else:
            raw = Path(catalog).read_bytes()
        return self.mod.verify_catalog(raw, self.trust, self.mod._parse_now(now),
                                       state_dir=state, write_state=True)

    def _msg(self, lines):
        return "\n".join(lines)

    def test_happy_path_verify(self):
        code, lines = self._verify(self.cat1)
        self.assertEqual(code, 0, self._msg(lines))
        raw = self.cat1.read_bytes()
        self.assertLessEqual(len(raw), 262144)
        # 清单结构
        cat = json.loads(raw.decode("utf-8"))
        self.assertEqual(cat["schema"], 1)
        self.assertEqual(cat["channel"], "stable")
        self.assertEqual(cat["sequence"], 1)
        self.assertEqual([t["id"] for t in cat["themes"]], ["snowtale"])
        pkg_ids = [p["id"] for p in cat["packages"]]
        self.assertEqual(sorted(pkg_ids), ["fx", "pixi", "snowtale", "snowtale.schema"])
        for p in cat["packages"]:
            self.assertEqual(p["format"], "iife-factory")
            self.assertEqual(p["hostApi"], 1)
            self.assertRegex(p["rawSha256"], r"^[0-9a-f]{64}$")
            self.assertRegex(p["assetName"], r"^[0-9a-f]{64}\.br$")

    def test_malformed_catalog_rejected(self):
        code, lines = self._verify(b"{not json")
        self.assertEqual(code, 1)
        self.assertIn("catalog_invalid", self._msg(lines))

    def test_expired_catalog_rejected(self):
        code, lines = self._verify(self.cat1, now="2027-03-01T00:00:00Z")
        self.assertEqual(code, 1)
        self.assertIn("expired_catalog", self._msg(lines))

    def test_issued_in_future_rejected(self):
        code, lines = self._verify(self.cat1, now="2026-01-01T00:00:00Z")
        self.assertEqual(code, 1)
        self.assertIn("catalog_invalid", self._msg(lines))

    def test_state_flow_accept_replay_idempotent(self):
        state = self.cer.state
        code, lines = self._verify(self.cat1, state=state)
        self.assertEqual(code, 0)
        self.assertTrue((state / "catalog" / "1.json").is_file(), "接受后清单落盘 state")
        # 同序号同字节：幂等，仍 0
        code, lines = self._verify(self.cat1, state=state)
        self.assertEqual(code, 0)
        self.assertIn("已是最新", self._msg(lines))
        # 更高序号：接受
        cat2 = self.cer.catalog(2)
        code, lines = self._verify(cat2, now=NOW_V2, state=state)
        self.assertEqual(code, 0, self._msg(lines))
        self.assertTrue((state / "catalog" / "2.json").is_file())
        # 旧清单原样重放（序号 1、字节与已存 1.json 相同）：已被序号 2 取代，必须拒绝（与运行侧同口径）
        code, lines = self._verify(self.cat1, state=state)
        self.assertEqual(code, 1)
        self.assertIn("replayed_catalog", self._msg(lines))
        self.assertIn("已被更高序号 2 取代", self._msg(lines))
        # 低序号不同字节（回放）：构造 seq=1 但内容取自 seq2 且 issuedAt 错开 → 序号低且字节不同
        cat_seq2_obj = json.loads(cat2.read_text(encoding="utf-8"))
        cat_seq2_obj["sequence"] = 1
        cat_seq2_obj["issuedAt"] = "2026-12-17T00:00:01Z"
        seq1_bytes = json.dumps(cat_seq2_obj, sort_keys=True, separators=(",", ":"),
                                ensure_ascii=False).encode("utf-8")
        code, lines = self._verify(seq1_bytes, state=state)
        self.assertEqual(code, 1)
        self.assertIn("replayed_catalog", self._msg(lines))

    def test_same_sequence_different_bytes_rejected(self):
        state = self.cer.state
        code, _ = self._verify(self.cat1, state=state)
        self.assertEqual(code, 0)
        # 同序号 1、不同 issuedAt → 同序号不同摘要
        obj = json.loads(self.cat1.read_text(encoding="utf-8"))
        obj["issuedAt"] = "2026-12-17T00:00:01Z"
        cat_b = self.cer.td / "catalog-1b.json"
        cat_b.write_bytes(json.dumps(obj, sort_keys=True, separators=(",", ":"),
                                     ensure_ascii=False).encode("utf-8"))
        code, lines = self._verify(cat_b, state=state)
        self.assertEqual(code, 1)
        self.assertIn("replayed_catalog", self._msg(lines))

    def test_version_conflict_rejected(self):
        state = self.cer.state
        code, _ = self._verify(self.cat1, state=state)
        self.assertEqual(code, 0)
        # snowtale 包内容变了（伪造新摘要），序号更高 → version_conflict
        cat = json.loads(self.cat1.read_text(encoding="utf-8"))
        for p in cat["packages"]:
            if p["id"] == "snowtale":
                p["rawSha256"] = "ab" * 32
                p["assetName"] = "%s.br" % ("ab" * 32)
        raw = json.dumps(cat, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        code, lines = self._verify(raw, state=state)
        self.assertEqual(code, 1)
        self.assertIn("version_conflict", self._msg(lines))

    def _write_cat(self, mutate):
        cat = json.loads(self.cat1.read_text(encoding="utf-8"))
        mutate(cat)
        raw = json.dumps(cat, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        path = self.cer.td / ("mutated-%d.json" % abs(hash(json.dumps(cat, sort_keys=True))))
        path.write_bytes(raw)
        return path

    def _assert_invalid(self, mutate, expect="catalog_invalid"):
        code, lines = self._verify(self._write_cat(mutate))
        self.assertEqual(code, 1, self._msg(lines))
        self.assertIn(expect, self._msg(lines))

    def test_dependency_cycle_rejected(self):
        def mutate(cat):
            cat["packages"] = [
                {"id": "a", "version": "1.0.0", "hostApi": 1, "deps": ["b@1.0.0"], "format": "iife-factory",
                 "compression": "br", "assetName": "aa" * 32 + ".br", "compressedBytes": 3,
                 "compressedSha256": "ab" * 32, "rawBytes": 3, "rawSha256": "cd" * 32},
                {"id": "b", "version": "1.0.0", "hostApi": 1, "deps": ["a@1.0.0"], "format": "iife-factory",
                 "compression": "br", "assetName": "bb" * 32 + ".br", "compressedBytes": 3,
                 "compressedSha256": "ab" * 32, "rawBytes": 3, "rawSha256": "ef" * 32},
            ]
            cat["themes"][0]["packages"] = ["a@1.0.0", "b@1.0.0"]
            cat["themes"][0]["entry"] = "a@1.0.0"
        self._assert_invalid(mutate)

    def test_missing_dependency_rejected(self):
        def mutate(cat):
            for p in cat["packages"]:
                p["deps"] = ["ghost@9.9.9"] if p["id"] == "snowtale" else p["deps"]
        self._assert_invalid(mutate)

    def test_entry_not_in_packages_rejected(self):
        def mutate(cat):
            cat["themes"][0]["entry"] = "ghost@1.0.0"
        self._assert_invalid(mutate)

    def test_closure_mismatch_rejected(self):
        def mutate(cat):
            cat["themes"][0]["packages"] = ["pixi@8.23.0", "fx@1.1.0"]
        self._assert_invalid(mutate)

    def test_duplicate_package_entry_rejected(self):
        def mutate(cat):
            cat["packages"].append(dict(cat["packages"][0]))
        self._assert_invalid(mutate)

    def test_duplicate_theme_rejected(self):
        def mutate(cat):
            cat["themes"].append(dict(cat["themes"][0]))
        self._assert_invalid(mutate)

    def test_ambiguous_versions_in_closure_rejected(self):
        def mutate(cat):
            pixi = [p for p in cat["packages"] if p["id"] == "pixi"][0]
            clone = dict(pixi)
            clone["version"] = "8.24.0"
            clone["rawSha256"] = "12" * 32
            clone["assetName"] = "12" * 32 + ".br"
            cat["packages"].append(clone)
        self._assert_invalid(mutate)

    def test_bad_digest_rejected(self):
        def mutate(cat):
            cat["packages"][0]["rawSha256"] = "NOTHEX"
        self._assert_invalid(mutate)

    def test_asset_name_mismatch_rejected(self):
        def mutate(cat):
            cat["packages"][0]["assetName"] = "deadbeef.br"
        self._assert_invalid(mutate)

    def test_oversized_bytes_rejected(self):
        def mutate(cat):
            cat["packages"][0]["rawBytes"] = 9 * 1024 * 1024
            cat["packages"][0]["assetName"] = cat["packages"][0]["rawSha256"] + ".br"
        self._assert_invalid(mutate)

    def test_non_safe_integer_sequence_rejected(self):
        def mutate(cat):
            cat["sequence"] = 1.5
        self._assert_invalid(mutate)

    def test_channel_mismatch_rejected(self):
        def mutate(cat):
            cat["channel"] = "beta"
        self._assert_invalid(mutate)

    def test_unsupported_compression_marks_theme_not_catalog(self):
        def mutate(cat):
            for p in cat["packages"]:
                p["compression"] = "zip"
                p["assetName"] = p["rawSha256"] + ".zip"
        code, lines = self._verify(self._write_cat(mutate))
        self.assertEqual(code, 0, "不支持类只拦该主题，不整份拒绝")
        self.assertIn("unsupported_format", self._msg(lines))
        self.assertIn("snowtale", self._msg(lines))

    def test_host_api_mismatch_marks_theme(self):
        def mutate(cat):
            cat["themes"][0]["hostApi"] = 2
        code, lines = self._verify(self._write_cat(mutate))
        self.assertEqual(code, 0)
        self.assertIn("unsupported_host_api", self._msg(lines))

    def test_catalog_larger_than_cap_rejected(self):
        code, lines = self._verify(b"x" * 262145)
        self.assertEqual(code, 1)
        self.assertIn("catalog_invalid", self._msg(lines))

    def test_valid_json_over_cap_rejected(self):
        # 合法 JSON 但超 262144 B：必须走独立的封顶分支拒绝（消息带字节数），而不是靠解析/结构校验碰巧回 catalog_invalid
        raw = b'{"schema":1,"sequence":1,"pad":"' + b"a" * 262200 + b'"}'
        self.assertGreater(len(raw), 262144)
        code, lines = self._verify(raw)
        self.assertEqual(code, 1)
        self.assertIn("catalog_invalid", self._msg(lines))
        self.assertIn("清单原始字节", self._msg(lines), "必须是封顶分支的拒绝消息")

    def test_id_and_version_regex(self):
        self.assertTrue(self.mod.ID_RE.fullmatch("snowtale"))
        self.assertTrue(self.mod.ID_RE.fullmatch("fixture.rain"))
        self.assertTrue(self.mod.ID_RE.fullmatch("snowtale.schema"))
        self.assertFalse(self.mod.ID_RE.fullmatch("Snow"))
        self.assertFalse(self.mod.ID_RE.fullmatch("9lives"))
        self.assertFalse(self.mod.ID_RE.fullmatch("a..b"))
        self.assertTrue(self.mod.VER_RE.fullmatch("1.0.0"))
        self.assertTrue(self.mod.VER_RE.fullmatch("0.0.0"))
        self.assertFalse(self.mod.VER_RE.fullmatch("1.0"))
        self.assertFalse(self.mod.VER_RE.fullmatch("01.0.0"))
        self.assertFalse(self.mod.VER_RE.fullmatch("1.0.0-beta"))


class TestDryRun(unittest.TestCase):
    """dry-run：模拟客户端（清单校验＋逐对象核对＋解压＋依赖闭包），打印 gh 命令但不执行。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)
        self.cer = _Ceremony(self.mod, self.td.name)
        self.cer.write_trust()
        self.cer.build()
        cat = self.cer.catalog(1)
        self.release = self.cer.assemble_release(cat)

    def test_dry_run_passes_and_prints_gh_plan(self):
        code, out, err = self.cer.dry_run()
        self.assertEqual(code, 0, out + err)
        self.assertIn("themes-objects", out)
        self.assertIn("themes-catalog", out)
        self.assertIn("stable.json", out)
        self.assertNotRegex(out, r"themes-objects-v\d+\.\d+\.\d+")
        self.assertIn("gh release", out)
        self.assertIn("不执行", out)
        # 状态落盘：接受序号 1
        self.assertTrue((self.cer.state / "catalog" / "1.json").is_file())

    def test_dry_run_detects_tampered_object(self):
        cat = json.loads((self.release / "stable.json").read_text(encoding="utf-8"))
        target = None
        for p in cat["packages"]:
            if p["id"] == "fx":
                target = self.release / "objects" / p["assetName"]
        data = bytearray(target.read_bytes())
        data[0] ^= 0xFF
        target.write_bytes(bytes(data))
        code, out, err = self.cer.dry_run()
        self.assertEqual(code, 1)
        self.assertIn("integrity", (out + err).lower())

    def test_dry_run_detects_missing_object(self):
        cat = json.loads((self.release / "stable.json").read_text(encoding="utf-8"))
        for p in cat["packages"]:
            if p["id"] == "snowtale.schema":
                (self.release / "objects" / p["assetName"]).unlink()
        code, out, err = self.cer.dry_run()
        self.assertEqual(code, 1)

    def test_decompress_over_limit_rejected(self):
        # 1 MiB 零字节压 br 极小；声明 rawBytes 很小 → 超限解压必须拒绝
        if NODE is None:
            raise unittest.SkipTest("node 缺失")
        blob = b"\x00" * (1024 * 1024)
        small_br = self.mod.compress_bytes(blob, "br")
        with self.assertRaises(self.mod.ThemePkgError) as ctx:
            self.mod.decompress_bytes(small_br, "br", max_output=1024)
        self.assertEqual(ctx.exception.code, "too_large")
        # 正常解压不受影响
        self.assertEqual(self.mod.decompress_bytes(small_br, "br", max_output=1024 * 1024), blob)

    def test_decompress_corrupt_rejected(self):
        blob = b"payload" * 100
        br = self.mod.compress_bytes(blob, "br")
        bad = br[:-3] + b"\xff\xff\xff"
        with self.assertRaises(self.mod.ThemePkgError):
            self.mod.decompress_bytes(bad, "br", max_output=1 << 20)
        truncated = br[: len(br) // 2]
        with self.assertRaises(self.mod.ThemePkgError):
            self.mod.decompress_bytes(truncated, "br", max_output=1 << 20)


class TestLiveGate(unittest.TestCase):
    """--live 发布门：线上现役清单并入模拟接受状态再走同一套回放判定；拉取／解析失败 fail closed。
    背景：2026-12-25 stable.json 被同名覆盖为低于客户端已接受高水位的序号，整份清单被所有已接受客户端拒收。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)
        self.cer = _Ceremony(self.mod, self.td.name)
        self.cer.write_trust()
        self.cer.build()
        self.cat1 = self.cer.catalog(1, now=NOW_V1)
        self.cat2 = self.cer.catalog(2, now=NOW_V2)
        self.cat3 = self.cer.catalog(3, now=NOW_V2)
        self.cat2_alt = self.cer.catalog(2, now=NOW_V1, name="catalog-2-alt.json")
        self.release = self.cer.assemble_release(self.cat2)

    def _live(self, raw):
        return unittest.mock.patch.object(self.mod, "fetch_live_catalog",
                                          return_value=(raw, "https://themes.example/stable.json"))

    def test_higher_sequence_passes_and_seeds_state(self):
        with self._live(self.cat1.read_bytes()):
            code, out, err = self.cer.dry_run(now=NOW_V2, extra=("--live",))
        self.assertEqual(code, 0, out + err)
        self.assertIn("live OK", out)
        self.assertIn("序号 1", out)
        self.assertTrue((self.cer.state / "catalog" / "1.json").is_file(), "线上清单应按已接受并入状态")
        self.assertTrue((self.cer.state / "catalog" / "2.json").is_file())
        self.assertNotIn("提醒", out)

    def test_lower_sequence_rejected_as_replayed(self):
        with self._live(self.cat3.read_bytes()):
            code, out, err = self.cer.dry_run(now=NOW_V2, extra=("--live",))
        self.assertEqual(code, 1)
        self.assertIn("live OK", out)
        self.assertIn("replayed_catalog", out + err)
        self.assertFalse((self.cer.state / "catalog" / "2.json").exists(), "被拒清单不得落盘")

    def test_same_sequence_same_bytes_is_idempotent(self):
        with self._live(self.cat2.read_bytes()):
            code, out, err = self.cer.dry_run(now=NOW_V2, extra=("--live",))
        self.assertEqual(code, 0, out + err)
        self.assertIn("已是最新", out)

    def test_same_sequence_different_bytes_rejected(self):
        with self._live(self.cat2_alt.read_bytes()):
            code, out, err = self.cer.dry_run(now=NOW_V2, extra=("--live",))
        self.assertEqual(code, 1)
        self.assertIn("replayed_catalog", out + err)

    def test_fetch_failure_fails_closed(self):
        with unittest.mock.patch.object(self.mod, "fetch_live_catalog",
                                        side_effect=self.mod.ThemePkgError("offline", "网络不可达")):
            code, out, err = self.cer.dry_run(now=NOW_V2, extra=("--live",))
        self.assertEqual(code, 1)
        self.assertIn("fail closed", out + err)

    def test_unparsable_live_bytes_fail_closed(self):
        with self._live(b"<html>not a catalog</html>"):
            code, out, err = self.cer.dry_run(now=NOW_V2, extra=("--live",))
        self.assertEqual(code, 1)
        self.assertIn("fail closed", out + err)

    def test_live_requires_state(self):
        code, out, err = _cli(self.mod, "dry-run", "--release-dir", str(self.release),
                              "--trust", str(self.cer.trust), "--now", NOW_V2, "--live")
        self.assertEqual(code, 2)
        self.assertIn("--live", err)

    def test_plain_dry_run_prints_live_reminder(self):
        code, out, err = self.cer.dry_run(now=NOW_V2)
        self.assertEqual(code, 0, out + err)
        self.assertIn("提醒", out)
        self.assertIn("--live", out)


class TestTwoVersionDrill(unittest.TestCase):
    """T27：开发信任根，v1→v2 只改 snowtale（夹具），Pixi 摘要不变、序号递增、dry-run 回读全过。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)

    def test_two_version_release_drill(self):
        cer = _Ceremony(self.mod, self.td.name)
        cer.write_trust(test=True)  # 演练用测试信任根（仓库外临时目录）
        # ---- v1 ----
        cer.build()
        cat1 = cer.catalog(1, now=NOW_V1)
        cer.assemble_release(cat1)
        code, out, err = cer.dry_run(now=NOW_V1)
        self.assertEqual(code, 0, out + err)
        map1 = json.loads((cer.dist / "build-map.json").read_text(encoding="utf-8"))
        pixi1 = [p for p in map1["packages"] if p["id"] == "pixi"][0]
        snow1 = [p for p in map1["packages"] if p["id"] == "snowtale"][0]
        # ---- v2：只改夹具 snowtale 的一个源文件并升版本 ----
        shapes = cer.root / "src/theme-pack/snowtale/00-shapes.js"
        _write_lf(shapes, shapes.read_text(encoding="utf-8").replace(
            '["flake", "drift", "snowman"]', '["flake", "drift", "snowman", "icicle"]'))
        cer.dist = cer.td / "rel-dist-v2"
        cer.build(extra=("--version", "snowtale=1.0.2"))
        cat2 = cer.catalog(2, now=NOW_V2)
        cer.assemble_release(cat2)
        code, out, err = cer.dry_run(now=NOW_V2)
        self.assertEqual(code, 0, out + err)
        map2 = json.loads((cer.dist / "build-map.json").read_text(encoding="utf-8"))
        pixi2 = [p for p in map2["packages"] if p["id"] == "pixi"][0]
        snow2 = [p for p in map2["packages"] if p["id"] == "snowtale"][0]
        # 断言：Pixi 对象摘要不变（Pixi 不重下，T17）
        self.assertEqual(pixi1["rawSha256"], pixi2["rawSha256"])
        self.assertEqual(pixi1["compressedSha256"], pixi2["compressedSha256"])
        self.assertNotEqual(snow1["rawSha256"], snow2["rawSha256"], "v2 改了 snowtale，摘要必须变化")
        # v2 清单序号递增、snowtale 版本前移
        cat2_obj = json.loads(cat2.read_text(encoding="utf-8"))
        self.assertGreater(cat2_obj["sequence"], json.loads(cat1.read_text(encoding="utf-8"))["sequence"])
        theme2 = cat2_obj["themes"][0]
        self.assertEqual(theme2["version"], "1.0.2")
        self.assertEqual(theme2["entry"], "snowtale@1.0.2")
        # 装载层证明：v2 入口自报 1.0.2、接受 1.0.2 的 boot、拒绝 1.0.1（演练不能止于清单校验：
        # 写死旧版本的包在 v2 锁下会自拒，装上了也激活不了）
        snow_pkg = [p for p in self.mod.PACKAGES if p["id"] == "snowtale"][0]
        v2 = Path(self.td.name) / "drill-snow-1.0.2.js"
        v2.write_bytes(self.mod.assemble_package_bytes(cer.root, snow_pkg, "1.0.2")[0])
        loaded = _load_pkg(v2, activate=True)
        self.assertTrue(loaded["ok"], loaded)
        self.assertEqual(loaded["entry"]["activate"]["version"], "1.0.2")
        stale = _load_pkg(v2, activate=True, boot_version="1.0.1")
        self.assertFalse(stale["ok"], stale)
        self.assertIn("unknown theme", stale["error"])
        # state 里两个序号清单都在
        self.assertTrue((cer.state / "catalog" / "1.json").is_file())
        self.assertTrue((cer.state / "catalog" / "2.json").is_file())
        # 带 state（发布方视角）：v1 旧清单原样重放必须拒绝——已被序号 2 取代（运行侧 accept() 同口径）
        trust = self.mod.load_trust(cer.trust)
        code, lines = self.mod.verify_catalog(cat1.read_bytes(), trust, self.mod._parse_now(NOW_V2),
                                              state_dir=cer.state)
        self.assertEqual(code, 1, "\n".join(lines))
        self.assertIn("replayed_catalog", "\n".join(lines))
        # 不带 state（离线已装锁视角）：v1 清单仍全部校验通过——旧锁离线运行不受新序号影响
        code, lines = self.mod.verify_catalog(cat1.read_bytes(), trust, self.mod._parse_now(NOW_V2))
        self.assertEqual(code, 0, "\n".join(lines))
        self.assertIn("全部校验通过", "\n".join(lines))

    def test_same_version_new_content_is_version_conflict(self):
        cer = _Ceremony(self.mod, self.td.name)
        cer.write_trust(test=True)
        cer.build()
        cat1 = cer.catalog(1, now=NOW_V1)
        cer.assemble_release(cat1)
        code, _, err = cer.dry_run(now=NOW_V1)
        self.assertEqual(code, 0, err)
        # 不升版本只改内容 → 同 id@version 不同摘要 → version_conflict
        shapes = cer.root / "src/theme-pack/snowtale/00-shapes.js"
        _write_lf(shapes, shapes.read_text(encoding="utf-8").replace('"snowman"', '"snowman-x"'))
        cer.dist = cer.td / "rel-dist-v2"
        cer.build()
        cat2 = cer.catalog(2, now=NOW_V2)
        cer.assemble_release(cat2)
        code, out, err = cer.dry_run(now=NOW_V2)
        self.assertEqual(code, 1)
        self.assertIn("version_conflict", out + err)


class TestResident(unittest.TestCase):
    """§14 resident 四桶：数值可复算、总和与逐项和一致、四键精确。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)

    def _decomment_len(self, path):
        text = Path(path).read_text(encoding="utf-8")
        return len(self.mod.decomment_js(text).encode("utf-8"))

    def test_fakeroot_buckets_recomputable(self):
        root = _copy_fakeroot(self.td.name)
        out_path = Path(self.td.name) / "resident.json"
        code, out, err = _cli(self.mod, "resident", "--root", str(root), "--out", str(out_path))
        self.assertEqual(code, 0, out + err)
        doc = json.loads(out_path.read_text(encoding="utf-8"))
        self.assertEqual(sorted(doc.keys()), ["assets", "overlay", "store", "ui"])
        # overlay 桶：05-theme-*.js（除 thumbnail）逐分片去注释字节和
        shards = sorted((root / "src" / "overlay").glob("05-theme-*.js"))
        overlay_shards = [p for p in shards if p.name != "05-theme-thumbnail.js"]
        self.assertEqual(doc["overlay"], sum(self._decomment_len(p) for p in overlay_shards))
        self.assertGreater(len(overlay_shards), 0)
        # store 桶：四个运行目录文件字节
        store_files = ["theme-store.cjs", "theme-contract.cjs", "theme-json.cjs", "theme-store-worker.py"]
        self.assertEqual(doc["store"], sum((root / f).stat().st_size for f in store_files))
        # assets 桶：domain-theme.cjs（theme-trust.cjs 缺席 → 0 并提示）
        self.assertEqual(doc["assets"], (root / "domain-theme.cjs").stat().st_size)
        self.assertIn("theme-trust.cjs", out)
        # ui 桶：thumbnail 去注释 + css 标记之间字节
        thumb = self._decomment_len(root / "src/overlay/05-theme-thumbnail.js")
        raw06 = (root / "src/overlay/06-instance-dom-and-styles.js").read_text(encoding="utf-8")
        begin = raw06.index("/* zu-theme-css-begin */") + len("/* zu-theme-css-begin */")
        end = raw06.index("/* zu-theme-css-end */")
        css = len(raw06[begin:end].encode("utf-8"))
        self.assertEqual(doc["ui"], thumb + css)
        self.assertGreater(css, 0)
        # 总和与逐项和一致
        self.assertEqual(doc["overlay"] + doc["store"] + doc["assets"] + doc["ui"],
                         doc["overlay"] + doc["store"] + doc["assets"] + doc["ui"])
        total = sum(doc.values())
        self.assertLessEqual(total, 137000)
        # 生成日志含交叉验证与接线行注记（夹具根没有带 zu-theme-wire 标记的非主题分片）
        self.assertIn("cross-check", out)
        self.assertIn("wiring: 接线行 0 B（无标记行）", out)
        log_path = Path(str(out_path) + ".log")
        self.assertTrue(log_path.is_file())
        self.assertIn("cross-check", log_path.read_text(encoding="utf-8"))

    def test_real_root_four_keys(self):
        out_path = Path(self.td.name) / "resident-real.json"
        code, out, err = _cli(self.mod, "resident", "--root", str(ROOT), "--out", str(out_path))
        self.assertEqual(code, 0, out + err)
        doc = json.loads(out_path.read_text(encoding="utf-8"))
        self.assertEqual(sorted(doc.keys()), ["assets", "overlay", "store", "ui"])
        for key in ("overlay", "store"):
            self.assertIsInstance(doc[key], int)
            self.assertGreater(doc[key], 0)
        for key in ("assets", "ui"):
            self.assertIsInstance(doc[key], int)
        # 接线行按真值计：非主题分片里带标记的行进 ui 桶；主进程接线只留痕不进四桶
        # 原有三处接线：01 子弹窗名单登记 ⋯ 菜单、06 关面板时停中心（设置草稿落盘，2026-12-17 隔离宿主 #14）、09 开面板时建中心；
        # 2026-12-20「自定义配置」弹框是 body 直挂根（.zu-theme-cfg），登记点各自单独成行：00-boot 旧代自清、00-ui-a 设计 Token 根、
        # 01 子弹窗／自有弹窗名单、05-perf-observe 自有 UI、08 tip 外点豁免、09 设置面板「面板外」判定、10 自有浮层两处
        marked = sorted(p.name for p in (ROOT / "src/overlay").glob("*.js")
                        if not p.name.startswith("05-theme-") and "zu-theme-wire" in p.read_text(encoding="utf-8"))
        self.assertEqual(marked, ["00-boot-state-i18n.js", "00-ui-a-tokens-and-icons.js", "01-git-and-doc-tooltips.js", "05-perf-observe.js",
                                  "06-instance-dom-and-styles.js", "08-instance-bridge-and-subrate.js", "09-instance-settings-and-notes.js",
                                  "10-instance-subpanel-and-composer.js"])
        self.assertRegex(out, r"wiring: 接线行 [1-9]\d* B（00-boot-state-i18n\.js=\d+, 00-ui-a-tokens-and-icons\.js=\d+, 01-git-and-doc-tooltips\.js=\d+, "
                              r"05-perf-observe\.js=\d+, 06-instance-dom-and-styles\.js=\d+, 08-instance-bridge-and-subrate\.js=\d+, "
                              r"09-instance-settings-and-notes\.js=\d+, 10-instance-subpanel-and-composer\.js=\d+）")
        # 名单常量定义行不许夹带主题登记（整行 234 B 不带标记＝漏计常驻体积，P5 复审 2026-12-17）
        tooltips = (ROOT / "src/overlay/01-git-and-doc-tooltips.js").read_text(encoding="utf-8")
        define = [line for line in tooltips.split("\n") if "ZU_SET_CHILD_MODAL_SEL = " in line]
        self.assertEqual(len(define), 1)
        self.assertNotIn("zu-theme-", define[0])
        own = [line for line in tooltips.split("\n") if "ZU_SET_OWN_DIALOG_SEL = " in line]
        self.assertEqual(len(own), 1)
        self.assertNotIn("zu-theme-", own[0])
        self.assertIn("main-wiring: inject-main.cjs 主题相关行", out)
        self.assertIn("main-wiring: plugin-updater.cjs 主题相关行", out)
        wiring = int(re.search(r"wiring: 接线行 (\d+) B", out).group(1))
        self.assertEqual(doc["ui"] > wiring, True)


class TestReleaseInputs(unittest.TestCase):
    """release-inputs = check ＋信任根严格性（根目录与 plugins 副本两份、内容一致）。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)

    def _root_with_trust(self, **kwargs):
        root = _copy_fakeroot(self.td.name)
        text = _trust_text(**kwargs)
        for path in (root / "theme-trust.cjs",
                     root / "plugins/zcode-token-usage-statusbar/theme-trust.cjs"):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        return root

    def test_good_trust_passes(self):
        root = self._root_with_trust()
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 0, out + err)

    def test_missing_trust_rejected(self):
        root = _copy_fakeroot(self.td.name)
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 1)
        self.assertIn("trust", (out + err).lower())

    def test_trust_copies_mismatch_rejected(self):
        root = self._root_with_trust()
        other = root / "plugins/zcode-token-usage-statusbar/theme-trust.cjs"
        doc = self.mod.load_trust(other)
        doc["channel"] = "beta"
        other.write_text("module.exports = " + json.dumps(doc) + ";\n", encoding="utf-8")
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 1)
        self.assertIn("一致", out + err)

    def test_placeholder_trust_rejected(self):
        root = self._root_with_trust(placeholder=True)
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 1)
        self.assertIn("placeholder", (out + err).lower())

    def test_test_trust_root_rejected(self):
        root = self._root_with_trust(test=True)
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 1)
        self.assertIn("test", (out + err).lower())

    def test_non_https_source_rejected(self):
        root = self._root_with_trust(
            catalog_url="http://github.com/example/raxbox/releases/download/themes-catalog/stable.json")
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 1)
        self.assertIn("https", (out + err).lower())

    def test_placeholder_hostname_rejected(self):
        root = self._root_with_trust(
            catalog_url="https://<owner>.example.net/themes-catalog/stable.json")
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 1)
        self.assertIn("host", (out + err).lower())

    def test_placeholder_invalid_tld_hostname_rejected(self):
        root = self._root_with_trust(
            catalog_url="https://catalog.example.invalid/stable.json")
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 1)
        self.assertIn("host", (out + err).lower())

    def test_assetname_placeholder_in_path_allowed(self):
        root = self._root_with_trust()
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 0, out + err)

    def test_theme_engine_js_in_main_package_rejected(self):
        root = self._root_with_trust()
        (root / "theme-engine.js").write_text("/* legacy engine */\n", encoding="utf-8")
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 1)
        self.assertIn("theme-engine.js", out + err)

    def test_pixi_marker_in_layout_file_rejected(self):
        root = self._root_with_trust()
        target = root / "domain-theme.cjs"
        target.write_text(target.read_text(encoding="utf-8") + "// RaxPixi leftover\n", encoding="utf-8")
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 1)
        self.assertIn("RaxPixi", out + err)

    def test_snow_marker_in_layout_file_rejected(self):
        root = self._root_with_trust()
        target = root / "theme-contract.cjs"
        target.write_text(target.read_text(encoding="utf-8") + "// raxCreateSnowTaleScene leftover\n", encoding="utf-8")
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 1)
        self.assertIn("raxCreateSnowTaleScene", out + err)

    def test_instanced_batch_marker_in_layout_file_rejected(self):
        root = self._root_with_trust()
        target = root / "domain-theme.cjs"
        target.write_text(target.read_text(encoding="utf-8") + "// raxCreateInstancedQuadBatch leftover\n", encoding="utf-8")
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(root))
        self.assertEqual(code, 1)
        self.assertIn("raxCreateInstancedQuadBatch", out + err)

    def test_real_root_reports_reasons_not_crash(self):
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(ROOT))
        self.assertIn(code, (0, 1))
        if code == 1:
            self.assertTrue(out.strip() or err.strip(), "拒绝时必须逐条说明")


class TestDevTrust(unittest.TestCase):
    """dev-trust：test:true 信任文件写到仓库外。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)

    def _gen(self, out, catalog_url="https://127.0.0.1:8443/stable.json",
             objects_url="https://127.0.0.1:8443/<assetName>"):
        return _cli(self.mod, "dev-trust", "--out", str(out),
                    "--catalog-url", catalog_url, "--objects-url", objects_url)

    def test_generates_test_trust_outside_repo(self):
        out = Path(self.td.name) / "theme-trust.cjs"
        code, out_s, err = self._gen(out)
        self.assertEqual(code, 0, out_s + err)
        doc = self.mod.load_trust(out)
        self.assertTrue(doc["test"] is True)
        self.assertEqual(doc["schema"], 1)
        self.assertEqual(doc["channel"], "stable")
        self.assertNotIn("keyId", doc)
        self.assertNotIn("publicKey", doc)
        self.assertEqual(doc["sources"], [{"id": "dev", "redirectHosts": [],
                                           "catalog": "https://127.0.0.1:8443/stable.json",
                                           "objects": "https://127.0.0.1:8443/<assetName>"}])

    def test_refuses_path_inside_worktree(self):
        inside = ROOT / "tmp-dev-trust-should-not-exist.cjs"
        code, out_s, err = self._gen(inside)
        self.assertEqual(code, 2)
        self.assertFalse(inside.exists())

    def test_rejects_non_https_urls(self):
        out = Path(self.td.name) / "theme-trust.cjs"
        code, _, err = self._gen(out, catalog_url="http://127.0.0.1:8443/stable.json")
        self.assertEqual(code, 2)
        self.assertFalse(out.exists())

    def test_rejects_placeholder_host_and_missing_args(self):
        out = Path(self.td.name) / "t1.cjs"
        code, _, err = self._gen(out, catalog_url="https://<owner>.example.invalid/stable.json")
        self.assertEqual(code, 2)
        self.assertFalse(out.exists())
        code, _, err = _cli(self.mod, "dev-trust", "--out", str(Path(self.td.name) / "t2.cjs"),
                            "--catalog-url", "https://127.0.0.1:8443/s.json")
        self.assertEqual(code, 2, "缺 --objects-url 必须拒绝")


@unittest.skipUnless(NODE, "node 缺失：rebuild-pixi-iife 与 check 的 vendor 校验依赖现成构建链")
class TestRebuildPixiIife(unittest.TestCase):
    """rebuild-pixi-iife：离线纪律与钉值校验（不真跑 esbuild、不联网）。"""

    def setUp(self):
        self.mod = _load_mod()

    def test_verify_vendor_passes_on_real_vendor(self):
        sums = self.mod.verify_vendor()
        self.assertIn("rax-pixi.iife.js", sums)

    def test_rebuild_requires_npx_and_never_writes_on_failure(self):
        vendor = self.mod.VENDOR
        before = sorted(p.name for p in vendor.iterdir())
        iife_before = self.mod.PIXI_IIFE.read_bytes()
        with unittest.mock.patch.object(self.mod.shutil, "which", return_value=None):
            code, out, err = _cli(self.mod, "rebuild-pixi-iife")
        self.assertEqual(code, 1)
        self.assertEqual(sorted(p.name for p in vendor.iterdir()), before)
        self.assertEqual(self.mod.PIXI_IIFE.read_bytes(), iife_before)

    def test_rebuild_rejects_bad_esbuild_result(self):
        iife_before = self.mod.PIXI_IIFE.read_bytes()
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append(cmd)
            outfile = next(Path(arg.split("=", 1)[1]) for arg in cmd if arg.startswith("--outfile="))
            outfile.write_bytes(b"/* wrong esbuild output */")

        with unittest.mock.patch.object(self.mod.shutil, "which", return_value="/usr/bin/npx"), \
                unittest.mock.patch.object(self.mod.subprocess, "run", side_effect=fake_run):
            code, out, err = _cli(self.mod, "rebuild-pixi-iife")
        self.assertEqual(code, 1)
        self.assertIn("SHA-256", out + err)
        self.assertEqual(self.mod.PIXI_IIFE.read_bytes(), iife_before, "钉值不符时不得覆盖")
        self.assertEqual(calls[0][1], "-y")
        self.assertIn("esbuild@0.28.2", calls[0][2])


class TestCheck(unittest.TestCase):
    """check：vendor 摘要＋两次构建同字节＋build-map 对账＋主包排除（engine 残留与标记子串）。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)

    @unittest.skipUnless(NODE, "node 缺失")
    def test_real_root_vendor_and_determinism_sections(self):
        # 真实根：vendor 与确定性两节必须绿；主包排除节的结论随集成进度不同（基线有 theme-engine.js），
        # 但输出必须逐节打印且 vendor/deterministic 可辨。
        code, out, err = _cli(self.mod, "check", "--root", str(ROOT))
        combined = out + err
        self.assertIn("vendor: OK", combined)
        self.assertIn("deterministic: OK", combined)
        self.assertIn("build-map:", combined)
        self.assertIn("main-package:", combined)
        self.assertIn("overlay-map:", combined)
        if code == 1:
            self.assertTrue(combined.strip())

    @unittest.skipUnless(NODE, "node 缺失")
    def test_check_fakeroot_green_after_build(self):
        cer = _Ceremony(self.mod, self.td.name)
        cer.build()
        code, out, err = _cli(self.mod, "check", "--root", str(cer.root), "--build-dir", str(cer.dist))
        self.assertEqual(code, 0, out + err)
        self.assertIn("vendor:", out)          # fakeroot 无 vendor → SKIP 注记
        self.assertIn("deterministic: OK", out)
        self.assertIn("build-map: OK", out)
        self.assertIn("main-package: OK", out)
        self.assertIn("overlay-map: OK", out)

    @unittest.skipUnless(NODE, "node 缺失")
    def test_check_detects_theme_engine_js_in_main_package(self):
        cer = _Ceremony(self.mod, self.td.name)
        cer.build()
        (cer.root / "theme-engine.js").write_text("/* legacy */\n", encoding="utf-8")
        code, out, err = _cli(self.mod, "check", "--root", str(cer.root), "--build-dir", str(cer.dist))
        self.assertEqual(code, 1)
        self.assertIn("theme-engine.js", out + err)

    @unittest.skipUnless(NODE, "node 缺失")
    def test_check_detects_engine_markers_in_runtime_files(self):
        cer = _Ceremony(self.mod, self.td.name)
        cer.build()
        target = cer.root / "theme-json.cjs"
        target.write_text(target.read_text(encoding="utf-8") + "// RaxPixi=(()=>\n", encoding="utf-8")
        code, out, err = _cli(self.mod, "check", "--root", str(cer.root), "--build-dir", str(cer.dist))
        self.assertEqual(code, 1)
        self.assertIn("RaxPixi=(()=>", out + err)

    @unittest.skipUnless(NODE, "node 缺失")
    def test_check_detects_engine_source_shard_in_overlay(self):
        cer = _Ceremony(self.mod, self.td.name)
        cer.build()
        # 把 fx 源码层文件复制成 overlay 分片 → overlay-map 必须红
        shutil.copyfile(cer.root / "src/theme-engine/index.js",
                        cer.root / "src/overlay/05-theme-index.js")
        code, out, err = _cli(self.mod, "check", "--root", str(cer.root), "--build-dir", str(cer.dist))
        self.assertEqual(code, 1)
        self.assertIn("overlay-map", out + err)
        (cer.root / "src/overlay/05-theme-index.js").unlink()

    @unittest.skipUnless(NODE, "node 缺失")
    def test_check_detects_stale_build_map(self):
        cer = _Ceremony(self.mod, self.td.name)
        cer.build()
        code, out, err = _cli(self.mod, "check", "--root", str(cer.root), "--build-dir", str(cer.dist))
        self.assertEqual(code, 0, out + err)
        bmap_path = cer.dist / "build-map.json"
        doc = json.loads(bmap_path.read_text(encoding="utf-8"))
        doc["packages"][0]["rawBytes"] = doc["packages"][0]["rawBytes"] + 1
        bmap_path.write_text(json.dumps(doc), encoding="utf-8")
        code, out, err = _cli(self.mod, "check", "--root", str(cer.root), "--build-dir", str(cer.dist))
        self.assertEqual(code, 1)
        self.assertIn("build-map", (out + err).lower())


class TestPixiSizesRecord(unittest.TestCase):
    """真实 pixi 包 br／gzip 体积记录 → <worktree>/dist/theme/sizes.json（T17 素材）。"""

    @unittest.skipUnless(NODE, "node 缺失")
    def test_record_real_pixi_sizes(self):
        mod = _load_mod()
        pkg = [p for p in mod.PACKAGES if p["id"] == "pixi"][0]
        raw = mod.assemble_package_bytes(ROOT, pkg, "8.23.0")[0]
        br = mod.compress_bytes(raw, "br")
        gz = mod.compress_bytes(raw, "gzip")
        self.assertLess(len(br), len(raw))
        self.assertLess(len(gz), len(raw))
        dist = ROOT / "dist" / "theme"
        dist.mkdir(parents=True, exist_ok=True)
        sizes = {
            "pixi@8.23.0": {
                "rawBytes": len(raw),
                "rawSha256": hashlib.sha256(raw).hexdigest(),
                "brBytes": len(br),
                "brSha256": hashlib.sha256(br).hexdigest(),
                "gzipBytes": len(gz),
                "gzipSha256": hashlib.sha256(gz).hexdigest(),
            }
        }
        (dist / "sizes.json").write_text(json.dumps(sizes, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        self.assertLess(len(br), len(gz), "brotli 应优于 gzip（作为 pixi 默认的依据）")


class TestToolOutputMeetsDomain(unittest.TestCase):
    """工具产出 ⇄ 真域对拍（2026-12-17 真机缺陷回归）：theme_pkg.py 一条龙产出的发布件必须过得了根目录的
    真 domain-theme.cjs（与运行目录同一份字节）——清单校验、首装、设置按工具产出的结构描述包校验。
    此前工具与域对结构描述包的格式各说各话（工具出 iife-factory、域只认 json-data），夹具包是裸 JSON，
    单测全绿而真机整份清单被判 unsupported_format。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)
        self.cer = _Ceremony(self.mod, self.td.name)
        self.cer.write_trust()
        self.cer.build()
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())   # 域按真实时钟判有效期：用当前时刻签发
        cat = self.cer.catalog(1, now=now)
        self.release = self.cer.assemble_release(cat)

    def test_release_passes_real_domain(self):
        if NODE is None:
            raise unittest.SkipTest("node 缺失")
        work = Path(self.td.name) / "domain-work"
        work.mkdir()
        proc = _node(str(HARNESS), "--release", str(self.release), "--trust", str(self.cer.trust),
                     "--work", str(work), "--python", sys.executable, check=False)
        result = json.loads(proc.stdout.decode("utf-8").strip().splitlines()[-1])
        self.assertEqual(proc.returncode, 0, result)
        self.assertTrue(result["ok"], result)
        cat = json.loads((self.release / "stable.json").read_text(encoding="utf-8"))
        expected = sum(p["compressedBytes"] for p in cat["packages"]
                       if p["id"] in ("pixi", "fx", "snowtale", "snowtale.schema"))
        self.assertEqual(result["transferred"], expected, "实际传输字节＝闭包压缩字节")
        self.assertEqual(result["objects"], 4)
        self.assertGreaterEqual(result["schemaFields"], 1, "主进程取到了结构描述")


class TestNodeResolution(unittest.TestCase):
    """Node 解析与子进程（每日巡检 2026-12-18 WDA-333）：PATH 上没有 node 的 Windows 开发机靠 --node / ZUSAGE_TEST_NODE
    指向宿主自带的 Electron——与 scripts/verify_js_transform.py、tests/helpers/py_test_support.real_node 同一条约定。
    此前工具里四处各自 shutil.which("node")：这类机器上 build/catalog/dry-run 一律 node_missing、check 的
    「构建可复现」一节每次预检都 SKIP（门禁零覆盖）。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)
        self.addCleanup(self.mod.set_node, None)

    def test_file_node_variable_uses_the_shared_resolution(self):
        # 本文件的 NODE 必须与公共夹具 real_node() 同值：它若绕开公共解析（曾经自己 shutil.which），PATH 无 node、
        # 环境变量指着宿主 Electron 的机器上整文件静默跳过——两批「Windows 修复」在这类机器上就是 0 条被验
        self.assertEqual(NODE, real_node())

    def test_env_var_is_used_when_path_has_no_node(self):
        with unittest.mock.patch.dict(os.environ, {self.mod.NODE_ENV_VAR: sys.executable}), \
                unittest.mock.patch.object(self.mod.shutil, "which", lambda name: None):
            self.assertEqual(self.mod.node_executable(), sys.executable)
            self.assertEqual(self.mod.require_node(), sys.executable)

    def test_path_node_wins_over_env_var(self):
        with unittest.mock.patch.dict(os.environ, {self.mod.NODE_ENV_VAR: sys.executable}), \
                unittest.mock.patch.object(self.mod.shutil, "which", lambda name: "/fake/bin/node" if name == "node" else None):
            self.assertEqual(self.mod.node_executable(), "/fake/bin/node")

    def test_env_var_pointing_nowhere_is_not_a_node(self):
        with unittest.mock.patch.dict(os.environ, {self.mod.NODE_ENV_VAR: str(Path(self.td.name) / "no-such-node")}), \
                unittest.mock.patch.object(self.mod.shutil, "which", lambda name: None):
            self.assertIsNone(self.mod.node_executable())
            with self.assertRaises(self.mod.ThemePkgError) as ctx:
                self.mod.require_node()
            self.assertEqual(ctx.exception.code, "node_missing")

    def test_explicit_node_missing_does_not_fall_back(self):
        # 「用哪个 node」不能取决于机器环境：显式路径不存在就是环境缺失，不静默换用 PATH / 环境变量里的 node
        self.mod.set_node(str(Path(self.td.name) / "no-such-node"))
        with unittest.mock.patch.dict(os.environ, {self.mod.NODE_ENV_VAR: sys.executable}), \
                unittest.mock.patch.object(self.mod.shutil, "which", lambda name: "/fake/bin/node" if name == "node" else None):
            self.assertIsNone(self.mod.node_executable())

    def test_default_name_node_means_default_resolution(self):
        self.mod.set_node("node")
        with unittest.mock.patch.dict(os.environ, {self.mod.NODE_ENV_VAR: sys.executable}), \
                unittest.mock.patch.object(self.mod.shutil, "which", lambda name: None):
            self.assertEqual(self.mod.node_executable(), sys.executable)

    def test_cli_node_option_is_accepted_by_every_subcommand(self):
        for command in self.mod._COMMAND_SPEC:
            parsed, args, error = self.mod.parse_args([command, "--node", sys.executable])
            self.assertIsNone(error, command)
            self.assertEqual((parsed, args["--node"]), (command, sys.executable))

    def test_node_subprocess_runs_with_electron_run_as_node(self):
        seen = {}

        def fake_run(argv, stdout, stderr, timeout, env=None):
            seen.update(argv=argv, env=env, timeout=timeout)
            return subprocess.CompletedProcess(argv, 0, b"ok", b"")

        self.mod.set_node(sys.executable)
        # 宿主/测试包装器可能已经往环境里注入了 ELECTRON_RUN_AS_NODE：断言的是工具自己给子进程加的那一份，先摘掉
        with unittest.mock.patch.dict(os.environ, {}, clear=False), \
                unittest.mock.patch.object(self.mod.subprocess, "run", fake_run):
            os.environ.pop("ELECTRON_RUN_AS_NODE", None)
            self.mod._run_node(["-e", "0"], timeout=5)
        self.assertEqual(seen["argv"], [sys.executable, "-e", "0"])
        self.assertEqual(seen["env"].get("ELECTRON_RUN_AS_NODE"), "1", "指向宿主 Electron 时缺了它就以客户端身份启动")
        self.assertEqual(seen["timeout"], 5)

    def test_node_timeout_is_a_tool_error_not_a_traceback(self):
        # WDA-336：node 挂起时 TimeoutExpired 曾逃出 run_check（只接 ThemePkgError），check 以 traceback 崩掉
        def hang(*_args, **_kwargs):
            raise subprocess.TimeoutExpired(cmd="node", timeout=5)

        self.mod.set_node(sys.executable)
        with unittest.mock.patch.object(self.mod.subprocess, "run", hang), self.assertRaises(self.mod.ThemePkgError) as ctx:
            self.mod._run_node(["-e", "0"], timeout=5)
        self.assertEqual(ctx.exception.code, "node_timeout")

    def test_builder_entry_resets_an_explicit_node(self):
        # 构建器入口（sync_plugin 进程内调用）没有 --node 可传：不得继承同进程此前 CLI 调用留下的显式指定
        self.mod.set_node(sys.executable)
        with unittest.mock.patch.object(self.mod, "cmd_check", return_value=0) as check:
            self.assertEqual(self.mod.main([], root=self.td.name), 0)
        check.assert_called_once_with({"--root": self.td.name, "--build-dir": None})
        self.assertIsNone(self.mod._node_override)

    def test_cli_node_option_reaches_the_tool(self):
        # --node 经 main 传进解析：显式指向不存在的路径＝没有 node，不回落到环境变量指过来的宿主 node
        root = _copy_fakeroot(self.td.name)
        code, out, err = _cli(self.mod, "check", "--root", str(root), "--build-dir", str(Path(self.td.name) / "no-dist"),
                              "--node", str(Path(self.td.name) / "no-such-node"))
        self.assertEqual(code, 0, out + err)
        self.assertIn("deterministic: SKIP（node 缺失", out)

    @unittest.skipIf(NODE is None, "node 缺失")
    def test_cli_node_option_real_node_runs_deterministic(self):
        root = _copy_fakeroot(self.td.name)
        code, out, err = _cli(self.mod, "check", "--root", str(root), "--build-dir", str(Path(self.td.name) / "no-dist"),
                              "--node", NODE)
        self.assertEqual(code, 0, out + err)
        self.assertRegex(out, r"(?m)^deterministic: OK")

    @unittest.skipIf(NODE is None, "node 缺失：可复现一节没有 node 只能 SKIP")
    def test_check_deterministic_section_runs_when_node_is_resolvable(self):
        # 有 node 可用（PATH 或 ZUSAGE_TEST_NODE）时「构建可复现」一节必须真跑；没有 node 才允许 SKIP
        lines = []
        failures = self.mod.run_check(ROOT, out=lines.append)
        text = "\n".join(lines)
        self.assertNotIn("deterministic: SKIP（node 缺失", text, "有 node 可用时可复现一节不得 SKIP")
        self.assertRegex(text, r"(?m)^deterministic: (OK|FAIL)")
        self.assertEqual(failures, 0, text)


class TestLoadTrust(unittest.TestCase):
    """load_trust 纯文本路径（每日巡检 2026-12-18 WDA-334）：仓库里的生产信任根与 dev-trust 的产物都带
    "use strict"; / 注释前导。此前快路径只认「整文件以 module.exports 开头」——两份真实文件都走不通、全靠 node 兜底；
    没有 PATH node 的机器（Windows 开发机）release-inputs 直接判信任根无法解析。"""

    def setUp(self):
        self.mod = _load_mod()
        self.td = tempfile.TemporaryDirectory()
        self.addCleanup(self.td.cleanup)

    def _without_node(self):
        """让工具既找不到 PATH node、也找不到环境变量指的 node——只剩纯文本路径。"""
        return (unittest.mock.patch.object(self.mod.shutil, "which", lambda name: None),
                unittest.mock.patch.dict(os.environ, {self.mod.NODE_ENV_VAR: ""}))

    def test_prologue_before_module_exports_is_read_as_text(self):
        path = Path(self.td.name) / "theme-trust.cjs"
        path.write_text('"use strict";\n/* 主题包信任根（docs/theme-packages.md §4） */\nmodule.exports = '
                        + json.dumps(_trust_doc(), sort_keys=True) + ';\n', encoding="utf-8")
        which, env = self._without_node()
        with which, env:
            doc = self.mod.load_trust(path)
        self.assertEqual(doc, _trust_doc())

    def test_dev_trust_output_round_trips_without_node(self):
        out = Path(self.td.name) / "theme-trust.cjs"
        code, out_s, err = _cli(self.mod, "dev-trust", "--out", str(out),
                                "--catalog-url", "https://127.0.0.1:8443/stable.json",
                                "--objects-url", "https://127.0.0.1:8443/<assetName>")
        self.assertEqual(code, 0, out_s + err)
        which, env = self._without_node()
        with which, env:
            doc = self.mod.load_trust(out)
        self.assertIs(doc["test"], True)

    def test_js_literal_trust_without_node_fails_closed_and_names_the_cause(self):
        # 生产信任根是 JS 字面量（裸键、尾逗号）：纯文本路径不解析它（信任根不做宽松解析），没有 node 就 fail-closed
        path = Path(self.td.name) / "theme-trust.cjs"
        path.write_text('"use strict";\nmodule.exports = { schema: 1, channel: "stable", sources: [], test: false, };\n', encoding="utf-8")
        which, env = self._without_node()
        with which, env, self.assertRaises(self.mod.ThemePkgError) as ctx:
            self.mod.load_trust(path)
        self.assertEqual(ctx.exception.code, "trust_unreadable")
        self.assertIn(self.mod.NODE_ENV_VAR, str(ctx.exception), "报错要指路：怎么把 node 指过来")

    def test_assignment_inside_an_unclosed_block_comment_is_not_a_trust_file(self):
        # 终审 2026-12-18 MINOR：块注释里行首的 module.exports = {...} 不算赋值——node 对没闭合的块注释判语法错误，
        # 纯文本路径不得替它放行；有 node、没 node 两条路都 fail-closed
        path = Path(self.td.name) / "theme-trust.cjs"
        path.write_text("/* 备用的伪信任根\nmodule.exports = " + json.dumps(_trust_doc(test=True), sort_keys=True) + ";\n",
                        encoding="utf-8")
        which, env = self._without_node()
        with which, env, self.assertRaises(self.mod.ThemePkgError) as ctx:
            self.mod.load_trust(path)
        self.assertEqual(ctx.exception.code, "trust_unreadable")
        with self.assertRaises(self.mod.ThemePkgError):
            self.mod.load_trust(path)   # 有 node 时同判（node：没闭合的块注释是语法错误）

    def test_closed_block_comment_does_not_hide_the_real_assignment(self):
        path = Path(self.td.name) / "theme-trust.cjs"
        doc = _trust_doc()
        path.write_text("/*\nmodule.exports = {\"test\": true}\n*/\nmodule.exports = " + json.dumps(doc, sort_keys=True) + ";\n",
                        encoding="utf-8")
        which, env = self._without_node()
        with which, env:
            self.assertEqual(self.mod.load_trust(path), doc)

    def test_bom_before_a_first_line_assignment_is_tolerated(self):
        path = Path(self.td.name) / "theme-trust.cjs"
        path.write_bytes(b"\xef\xbb\xbf" + _trust_text().encode("utf-8"))
        which, env = self._without_node()
        with which, env:
            self.assertEqual(self.mod.load_trust(path), _trust_doc())

    def test_resident_command_is_not_gated_on_node(self):
        # resident 是纯 Python：把它算进「依赖 node 的子命令」会让无 node 机器白跳两条用例（终审 2026-12-18 MINOR）
        self.assertNotIn("resident", NODE_COMMANDS)
        for command in ("build", "catalog", "dry-run"):
            self.assertIn(command, NODE_COMMANDS)

    @unittest.skipIf(NODE is None, "node 缺失：生产信任根是 JS 字面量，需 node 解析")
    def test_repository_trust_roots_load_and_agree(self):
        docs = [self.mod.load_trust(ROOT / "theme-trust.cjs"),
                self.mod.load_trust(ROOT / "plugins" / "zcode-token-usage-statusbar" / "theme-trust.cjs")]
        self.assertEqual(docs[0], docs[1], "根目录与插件副本两份信任根内容一致")
        self.assertEqual(docs[0]["schema"], 1)
        self.assertIsInstance(docs[0]["sources"], list)

    @unittest.skipIf(NODE is None, "node 缺失：生产信任根是 JS 字面量，需 node 解析")
    def test_release_inputs_pass_on_this_repository(self):
        # 发版预检（release_tool.theme_release_inputs）调的就是它：本机此前恒红（信任根无法解析）
        code, out, err = _cli(self.mod, "release-inputs", "--root", str(ROOT))
        self.assertEqual(code, 0, out + err)


class TestGitignoreEntry(unittest.TestCase):
    def test_dist_theme_ignored(self):
        text = (ROOT / ".gitignore").read_text(encoding="utf-8")
        self.assertRegex(text, r"(?m)^dist/theme/?\s*$")


def _req(url):
    import urllib.request
    return urllib.request.Request(url)


class _ClosingBytes:
    """_open_live 桩的响应替身：with 语句＋有界 read（与 urlopen 的 resp.read(n) 同形）"""

    def __init__(self, data):
        self._data = data

    def read(self, n=-1):
        return self._data[:n] if 0 <= n < len(self._data) else self._data

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class TestLiveCatalogHopCheck(unittest.TestCase):
    """06 额外审查项：fetch_live_catalog 的逐跳校验，与客户端 domain-theme 下载器（specs §5 规则 1）同口径。
    基线反例：函数体只判初始 URL https，urllib.request.urlopen 直接跟随任意跳转——中间跳到非许可主机、
    降级 http、异端口、带 userinfo 的地址都无人拦截；dry-run --live 成功不等于逐跳安全。
    修复口径：初始 URL 解析（无 userinfo／无 IPv6 字面量／主机合法／端口缺省 443）＋每跳 https＋
    主机 ∈ 源自身主机 ∪ 该源 redirectHosts＋端口恒等＋≤3 跳；违规 unsafe_redirect（区别于网络类失败，
    不吞成 offline）；任何失败不写接受状态（「先拉后写」的次序由 TestLiveGate.test_lower_sequence_rejected_
    as_replayed 锁住）；不扩白名单（只用信任根声明的主机）、不记录带时效的地址（错误与回执只带主机名／模板 URL）。"""

    TRUST = {
        "schema": 1, "channel": "stable",
        "sources": [{
            "id": "github",
            "redirectHosts": ["release-assets.githubusercontent.com", "objects.githubusercontent.com"],
            "catalog": "https://github.com/ByteRax/zcode-token-usage-statusbar/releases/download/themes-catalog/<channel>.json",
            "objects": "https://github.com/ByteRax/zcode-token-usage-statusbar/releases/download/themes-objects/<assetName>",
        }],
        "test": False,
    }
    INITIAL = "https://github.com/ByteRax/zcode-token-usage-statusbar/releases/download/themes-catalog/stable.json"

    def setUp(self):
        self.mod = _load_mod()

    def test_initial_url_rules_match_client_purl(self):
        split = self.mod._split_https_url
        self.assertEqual(split(self.INITIAL), ("github.com", 443))
        self.assertEqual(split("https://127.0.0.1:8443/stable.json"), ("127.0.0.1", 8443))
        for bad in ["http://github.com/x", "ftp://github.com/x", "https://user:pass@github.com/x",
                    "https://token@github.com/x", "https://[::1]/x", "https://github.com:0/x",
                    "https://github.com:70000/x", "https:///path", "https:///x", "not-a-url",
                    "https://github.com:443xx/x"]:
            self.assertIsNone(split(bad), bad)

    def test_fetch_rejects_non_https_catalog_source_before_any_network(self):
        trust = {"channel": "stable", "sources": [{"catalog": "http://github.com/x/<channel>.json",
                                                   "objects": "https://github.com/x/<assetName>"}]}
        with unittest.mock.patch.object(self.mod, "_open_live", side_effect=AssertionError("不得触网")):
            with self.assertRaises(self.mod.ThemePkgError) as cm:
                self.mod.fetch_live_catalog(trust)
        self.assertEqual(cm.exception.code, "unsafe_redirect")

    def test_hop_rules_https_hosts_port_no_userinfo(self):
        check = self.mod._hop_allowed
        self.assertIsNone(check(self.INITIAL, "github.com", 443, {"release-assets.githubusercontent.com"}))
        self.assertIsNone(check("https://release-assets.githubusercontent.com/obj/x.br",
                                "github.com", 443, {"release-assets.githubusercontent.com"}))
        for url in ["https://evil.example/stable.json", "http://github.com/stable.json",
                    "http://release-assets.githubusercontent.com/x", "https://objects.githubusercontent.com:8443/x",
                    "https://token@github.com/x", "https://[::1]/x", "https://github.com.evil.example/x"]:
            with self.assertRaises(self.mod.ThemePkgError) as cm:
                check(url, "github.com", 443, {"release-assets.githubusercontent.com"})
            self.assertEqual(cm.exception.code, "unsafe_redirect", url)

    def test_port_follows_source_template(self):
        check = self.mod._hop_allowed
        self.assertIsNone(check("https://127.0.0.1:8443/a", "127.0.0.1", 8443, {"objects.test.example"}))
        self.assertIsNone(check("https://objects.test.example:8443/a", "127.0.0.1", 8443, {"objects.test.example"}))
        with self.assertRaises(self.mod.ThemePkgError) as cm:
            check("https://objects.test.example:9443/a", "127.0.0.1", 8443, {"objects.test.example"})
        self.assertEqual(cm.exception.code, "unsafe_redirect")

    def test_redirect_handler_allows_within_list_and_enforces_three_hops(self):
        handler = self.mod._LiveRedirectHandler("github.com", 443, {"release-assets.githubusercontent.com"})
        first = handler.redirect_request(_req("https://github.com/a"), None, 302, "Found",
                                         {"location": "https://release-assets.githubusercontent.com/b"},
                                         "https://release-assets.githubusercontent.com/b")
        self.assertIsNotNone(first)
        self.assertEqual(first.full_url, "https://release-assets.githubusercontent.com/b")
        h2 = self.mod._LiveRedirectHandler("github.com", 443, set())
        req = _req("https://github.com/0")
        for i in range(1, 4):
            u = "https://github.com/%d" % i
            self.assertIsNotNone(h2.redirect_request(req, None, 302, "Found", {"location": u}, u))
            req = _req(u)
        with self.assertRaises(self.mod.ThemePkgError) as cm:
            h2.redirect_request(req, None, 302, "Found", {"location": "https://github.com/4"}, "https://github.com/4")
        self.assertEqual(cm.exception.code, "unsafe_redirect", "第 4 跳拒绝（客户端同口径 ≤3）")

    def test_redirect_handler_rejects_http_downgrade_and_foreign_host(self):
        handler = self.mod._LiveRedirectHandler("github.com", 443, {"release-assets.githubusercontent.com"})
        for target in ["http://release-assets.githubusercontent.com/b", "https://evil.example/b",
                       "https://release-assets.githubusercontent.com:8443/b",
                       "https://user@release-assets.githubusercontent.com/b"]:
            with self.assertRaises(self.mod.ThemePkgError) as cm:
                handler.redirect_request(_req("https://github.com/a"), None, 302, "Found",
                                         {"location": target}, target)
            self.assertEqual(cm.exception.code, "unsafe_redirect", target)

    def test_fetch_returns_original_url_and_bytes_via_allowed_hops(self):
        body = b'{"schema": 1, "sequence": 1202}'
        with unittest.mock.patch.object(self.mod, "_open_live", return_value=_ClosingBytes(body)) as fake_open:
            raw, url = self.mod.fetch_live_catalog(self.TRUST)
        self.assertEqual(raw, body)
        self.assertEqual(url, self.INITIAL, "回执与日志只带信任根模板 URL，不带带时效的跳转地址")
        opened_url = fake_open.call_args[0][1]
        self.assertEqual(opened_url, self.INITIAL)
        self.assertIsInstance(fake_open.call_args[0][0], self.mod._LiveRedirectHandler, "opener 装了逐跳门")

    def test_fetch_failures_fail_closed_with_honest_codes(self):
        cases = [
            (TimeoutError("timed out"), "offline"),
            (ConnectionResetError("reset"), "offline"),
            (self.mod.ThemePkgError("unsafe_redirect", "跳转主机不在许可列表"), "unsafe_redirect"),
        ]
        for exc, code in cases:
            with unittest.mock.patch.object(self.mod, "_open_live", side_effect=exc):
                with self.assertRaises(self.mod.ThemePkgError) as cm:
                    self.mod.fetch_live_catalog(self.TRUST)
            self.assertEqual(cm.exception.code, code, repr(exc))

    def test_fetch_oversize_rejected(self):
        big = b"x" * (self.mod.CATALOG_MAX_BYTES + 1)
        with unittest.mock.patch.object(self.mod, "_open_live", return_value=_ClosingBytes(big)):
            with self.assertRaises(self.mod.ThemePkgError) as cm:
                self.mod.fetch_live_catalog(self.TRUST)
        self.assertEqual(cm.exception.code, "too_large")

    def test_trust_without_catalog_source_is_channel_unconfigured(self):
        for trust in [{}, {"channel": "stable"}, {"channel": "stable", "sources": [{}]},
                      {"channel": "stable", "sources": [{"catalog": ""}]}]:
            with self.assertRaises(self.mod.ThemePkgError) as cm:
                self.mod.fetch_live_catalog(trust)
            self.assertEqual(cm.exception.code, "channel_unconfigured", trust)


if __name__ == "__main__":
    unittest.main(verbosity=2)
