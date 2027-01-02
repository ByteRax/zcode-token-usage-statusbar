#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""主题按需分发构建工具（specs/theme-on-demand.md §3/§4/§13/§14，替代 build_theme_engine.py）。

子命令（§13.1）：
  build           产出 objects/<rawSha256>.<br|gz> 与 build-map.json，回填静态目录 bytes
  catalog         由 build 产物生成清单原始字节（即发布资产 stable.json）
  dry-run         模拟客户端：清单校验＋逐对象核对摘要与解压＋依赖闭包；打印 gh 命令但不执行。
                  发布前加 --live：先拉线上现役清单并入模拟接受状态，新清单序号不高于线上现值即拒（2026-12-25 序号回退事故的门）
  resident        生成 §14 四桶 resident.json
  release-inputs  check ＋信任根严格性（release_tool.py preflight 调用）
  dev-trust       生成 test:true 开发信任文件（仅仓库外）
  rebuild-pixi-iife  显式 vendor 重建（esbuild 0.28.2，SHA256SUMS 钉值校验）
  check           vendor 摘要＋构建可复现＋build-map 对账＋主包排除＋overlay 映射

通用参数 --node <可执行文件>：压缩/校验/兜底解析用的 node（PATH 上没有 node 的机器，如 Windows 开发机指向宿主
自带的 ZCode.exe）。缺省先找 PATH 上的 node，其次环境变量 ZUSAGE_TEST_NODE——与 scripts/verify_js_transform.py 同一条。

纪律：Python 3.8+ 标准库；压缩/解压/语法与 vm 校验经子进程调 node（zlib/vm）；
默认全部离线，rebuild-pixi-iife 与 dry-run --live（发布门，拉线上现役清单）除外。
"""
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request   # noqa: 仅 fetch_live_catalog/_open_live 的发布门联网（dry-run --live）与逐跳门处理器定义用
from datetime import datetime, timedelta, timezone
from pathlib import Path

CHECKOUT_ROOT = Path(__file__).resolve().parents[1]
VENDOR = CHECKOUT_ROOT / "src" / "theme-engine" / "vendor" / "pixi.js" / "8.23.0"
PIXI_IIFE = VENDOR / "rax-pixi.iife.js"
PIXI_MJS = VENDOR / "pixi.min.mjs"
PIXI_LICENSE = VENDOR / "LICENSE"
PIXI_SUMS = VENDOR / "SHA256SUMS"

# 层序沿用被替代的 scripts/build_theme_engine.py 的 LAYER_ORDER（层内按文件名字典序）。
LAYER_ORDER = ["runtime", "motion", "physics", "integration", "renderers", "scenes", "shaders"]
FX_LAYERS = [layer for layer in LAYER_ORDER if layer in ("runtime", "motion", "integration", "renderers", "shaders")]
PART_RE = re.compile(r"^[0-9]{2}-[A-Za-z0-9_-]+\.js$|^[A-Za-z0-9_-]+\.js$")
PART_PREFIX_RE = re.compile(r"^[0-9]{2}-")

ID_RE = re.compile(r"^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$")
VER_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
ISO_TIME_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
# 跨分片接线行标记：非主题分片里为接主题新增/改动的行以此注释收尾，resident 按去注释后字节计入 ui 桶。
WIRING_MARK = "zu-theme-wire"
# 入口包的版本声明（包源里只允许出现一次）：构建按本次版本盖戳，见 stamp_entry_version。
ENTRY_VERSION_RE = re.compile(r'^var PKG_VERSION = "(\d+\.\d+\.\d+)";$', re.M)

CATALOG_MAX_BYTES = 262144
PACKAGE_MAX_BYTES = 8 * 1024 * 1024
SAFE_INT_MAX = 2 ** 53 - 1
HOST_API_SUPPORTED = [1]
FORMAT_SUPPORTED = "iife-factory"
COMPRESSION_EXT = {"br": ".br", "gzip": ".gz"}
CATALOG_CHANNEL_DEFAULT = "stable"
CATALOG_TTL = timedelta(days=30)

PIXI_EXPORTS = ["Application", "Container", "Sprite", "Graphics", "Texture", "CanvasSource",
                "Shader", "RendererType", "Rectangle", "Mesh", "Geometry"]

# check／release-inputs 的主包排除标记（登记代理 2026-12-17 口径；布局扫描另加 pixi 产物标记）。
CHECK_MARKERS = ("RaxPixi=(()=>", "raxCreateSnowTaleScene", "zuSnowCreateSimulation", "raxCreateThemeFxRuntime",
                 "raxCreateInstancedQuadBatch", "zuFrostRinkCreateInstance")
LAYOUT_MARKERS = CHECK_MARKERS + ("RaxPixi", "pixi.min.mjs", "rax-pixi.iife")
RUNTIME_MARKER_FILES = ("overlay.js", "inject-main.cjs", "domain-theme.cjs", "theme-store.cjs",
                        "theme-contract.cjs", "theme-json.cjs", "theme-trust.cjs")
PLUGIN_DIR = "plugins/zcode-token-usage-statusbar"
MAIN_WIRING_FILES = ("inject-main.cjs", "plugin-updater.cjs")

# 主包运行文件里的主题常驻物（resident §14）。
STORE_BUCKET_FILES = ["theme-store.cjs", "theme-contract.cjs", "theme-json.cjs", "theme-store-worker.py"]
ASSETS_BUCKET_FILES = ["domain-theme.cjs", "theme-trust.cjs"]
RESIDENT_BUDGET = 137000
THEME_CSS_BEGIN = "/* zu-theme-css-begin */"
THEME_CSS_END = "/* zu-theme-css-end */"

THEME_VERSION_FLAG_NOTE = "--version 接受 <pkgId>=<主.次.修>，可重复"


class ThemePkgError(Exception):
    """携带机器可读 code 的工具错误（too_large / integrity_failed / catalog_invalid …）。"""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


# --------------------------------------------------------------------------
# 基础工具
# --------------------------------------------------------------------------

def sha256_hex(data):
    return hashlib.sha256(data).hexdigest()


def atomic_write_bytes(path, data, mode=None):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, staging = tempfile.mkstemp(prefix="." + path.name + ".", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
        if mode is not None:
            os.chmod(staging, mode)
        os.replace(staging, path)
    finally:
        try:
            os.unlink(staging)
        except OSError:
            pass


def atomic_write_text(path, text, mode=None):
    atomic_write_bytes(path, text.encode("utf-8"), mode)


def is_inside_checkout(path):
    path = Path(path).resolve()
    try:
        return os.path.commonpath([str(path), str(CHECKOUT_ROOT)]) == str(CHECKOUT_ROOT)
    except ValueError:
        return False


def _load_sibling_module(name, filename):
    path = Path(__file__).resolve().with_name(filename)
    code = compile(path.read_bytes(), str(path), "exec")
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(name, path))
    exec(code, module.__dict__)
    return module


def decomment_js(text):
    """去注释（scripts/js_strip_comments.py，同款纪律：只删注释、不动任何换行）。"""
    return _load_sibling_module("js_strip_comments_theme_pkg", "js_strip_comments.py").strip_js_comments(text)


# --------------------------------------------------------------------------
# 清单严格解析（parseThemeJson 纪律：重复键、原型键、非有限数、尾随数据一律拒绝）
# --------------------------------------------------------------------------

_PROTO_KEYS = ("__proto__", "prototype", "constructor")


def _reject_pairs(pairs):
    keys = [k for k, _ in pairs]
    if len(keys) != len(set(keys)):
        raise ThemePkgError("catalog_invalid", "清单存在重复键")
    for key in keys:
        if key in _PROTO_KEYS:
            raise ThemePkgError("catalog_invalid", "清单存在原型键: %s" % key)
    return dict(pairs)


def _reject_constant(token):
    raise ThemePkgError("catalog_invalid", "清单存在非有限数: %s" % token)


def _parse_float(text):
    value = float(text)
    if value != value or value in (float("inf"), float("-inf")):
        raise ThemePkgError("catalog_invalid", "清单存在非有限数: %s" % text)
    return value


def parse_catalog_strict(text):
    try:
        return json.loads(text, object_pairs_hook=_reject_pairs, parse_constant=_reject_constant,
                          parse_float=_parse_float)
    except json.JSONDecodeError as exc:
        raise ThemePkgError("catalog_invalid", "清单 JSON 非法: %s" % exc) from None


def _canonical_json_bytes(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


# --------------------------------------------------------------------------
# Node 解析与子进程（压缩/解压、语法检查、vm 校验、schema 提取、信任根兜底解析）
# --------------------------------------------------------------------------

# 与 scripts/verify_js_transform.py 同一条约定：调用方显式指定（--node / set_node）→ PATH 上的 node → 环境变量
# ZUSAGE_TEST_NODE。Windows 开发机 PATH 上通常没有 node，只有宿主自带的 Electron（带 ELECTRON_RUN_AS_NODE=1 当 Node
# 用）：check_all.py 把 --node 转交进来；进程内调用方（sync_plugin 的构建器入口、发版链、测试）没有 --node 可传，靠
# 环境变量指过来。此前四处各自 shutil.which("node")：这类机器上 build/catalog/dry-run 一律 node_missing、check 的
# 「构建可复现」一节每次预检都 SKIP、生产信任根解析不了——release-inputs 必红（每日巡检 2026-12-18 WDA-333）。
NODE_ENV_VAR = "ZUSAGE_TEST_NODE"
_NODE_DEFAULT = "node"
_node_override = None


def set_node(executable):
    """指定 node 可执行文件；传 None 或默认名 node 恢复默认解析（PATH 上的 node，其次 ZUSAGE_TEST_NODE）。"""
    global _node_override
    _node_override = executable or None


def node_executable():
    """node 可执行文件；找不到返回 None，由调用方按环境缺失处理。显式指定的不回落：路径不存在就是环境缺失，
    不静默换用别的 node——「用哪个 node 做压缩/校验」不能取决于机器环境。不带分隔符的名字按 PATH 解析。"""
    executable = _node_override
    if executable and executable != _NODE_DEFAULT:
        if os.sep in executable or (os.altsep and os.altsep in executable):
            return executable if Path(executable).is_file() else None
        return shutil.which(executable)
    found = shutil.which(_NODE_DEFAULT)
    if found:
        return found
    candidate = os.environ.get(NODE_ENV_VAR)
    return candidate if candidate and Path(candidate).is_file() else None


def require_node():
    node = node_executable()
    if not node:
        raise ThemePkgError("node_missing", "本机无 node（构建期压缩/校验依赖 node zlib/vm；PATH 上没有时用 --node 或环境变量 %s 指过来）" % NODE_ENV_VAR)
    return node


def node_env():
    """node 子进程环境。--node / 环境变量指向宿主的 Electron 时必须带 ELECTRON_RUN_AS_NODE=1：缺了它 Electron 以
    完整客户端身份启动；对正式 Node 无影响。"""
    return dict(os.environ, ELECTRON_RUN_AS_NODE="1")


def _run_node(argv, timeout):
    """跑 node 子进程（经 require_node 解析、带 ELECTRON_RUN_AS_NODE）；超时归 ThemePkgError——TimeoutExpired 此前
    逃出 run_check（只接 ThemePkgError），node 一挂起 check 就以 traceback 崩掉（每日巡检 2026-12-18 WDA-336）。"""
    try:
        return subprocess.run([require_node(), *argv], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              timeout=timeout, env=node_env())
    except subprocess.TimeoutExpired:
        raise ThemePkgError("node_timeout", "node 子进程超时（%ss）：%s" % (timeout, argv[0] if argv else "")) from None


# --------------------------------------------------------------------------
# 信任根加载（theme-trust.cjs：module.exports = {...}；纯文本优先，node 兜底）
# --------------------------------------------------------------------------

# 纯文本路径认的形状：行首的 `module.exports = <严格 JSON>`，前面可以有 "use strict"; 与注释——仓库里的生产信任根
# 和 dev-trust 的产物都是这个形状。此前只认「整文件以 module.exports 开头」，两份真实文件都走不通、全靠 node 兜底；
# 没有 PATH node 的机器（Windows 开发机）release-inputs 直接判信任根无法解析（每日巡检 2026-12-18 WDA-334）。
_MODULE_EXPORTS_RE = re.compile(r"(?m)^[ \t]*module\.exports\s*=")
# 定位赋值前先把块注释（含没闭合的）抹成等长空白：注释里行首的 module.exports = {...} 不算赋值——node 对没闭合的
# 块注释判语法错误，纯文本路径不能替它放行。只抹定位用的副本，取值仍从原文切（与 node 的结论一致）。
_BLOCK_COMMENT_RE = re.compile(r"/\*.*?\*/|/\*(?:(?!\*/).)*\Z", re.S)


def _blank_block_comments(text):
    return _BLOCK_COMMENT_RE.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), text)


def load_trust(path):
    path = Path(path)
    if not path.is_file():
        raise ThemePkgError("trust_unreadable", "信任文件缺失: %s" % path.name)
    text = path.read_text(encoding="utf-8-sig")   # 带 BOM 的文件 node 认，纯文本路径同样认
    match = _MODULE_EXPORTS_RE.search(_blank_block_comments(text))
    candidate = text[match.end():].strip().rstrip(";").strip() if match else text.strip()
    try:
        return json.loads(candidate)
    except (json.JSONDecodeError, ValueError):
        pass
    # JS 字面量（裸键、尾逗号）只有 node 认——生产信任根就是这种写法；信任根不做宽松的文本解析
    if node_executable():
        proc = _run_node(["-e", "process.stdout.write(JSON.stringify(require(process.argv[1])))", str(path.resolve())],   # 相对路径须先解析：require 把不带 ./ 的相对名当裸模块名
                         timeout=30)
        if proc.returncode == 0:
            try:
                return json.loads(proc.stdout.decode("utf-8"))
            except ValueError:
                pass
        raise ThemePkgError("trust_unreadable", "信任文件无法解析为 JSON: %s" % path.name)
    raise ThemePkgError("trust_unreadable", "信任文件无法解析为 JSON（纯文本只认 module.exports = <严格 JSON>，JS 字面量要有 node；"
                                            "本机没有——用 --node 或环境变量 %s 指过来）: %s" % (NODE_ENV_VAR, path.name))


def _node_tempfile(data, suffix):
    fd, name = tempfile.mkstemp(suffix=suffix)
    with os.fdopen(fd, "wb") as stream:
        stream.write(data)
    return Path(name)


_ZLIB_SCRIPT = (
    "const zlib=require('zlib'),fs=require('fs');"
    "const [op,fmt,inp,outp,maxOut]=process.argv.slice(1);"
    "const data=fs.readFileSync(inp);"
    "if(op==='c'){const buf=fmt==='br'?zlib.brotliCompressSync(data):zlib.gzipSync(data);"
    "  fs.writeFileSync(outp,buf);process.stdout.write(String(buf.length));}"
    "else{const opts=maxOut?{maxOutputLength:Number(maxOut)}:{};"
    "  const buf=fmt==='br'?zlib.brotliDecompressSync(data,opts):zlib.gunzipSync(data,opts);"
    "  fs.writeFileSync(outp,buf);process.stdout.write(String(buf.length));}"
)


def _node_zlib(op, fmt, data, max_output=None):
    require_node()   # 先解析再落临时文件：node 缺失时不留残留
    src = _node_tempfile(data, ".bin")
    dst = _node_tempfile(b"", ".out")
    try:
        argv = ["-e", _ZLIB_SCRIPT, op, fmt, str(src), str(dst)]
        if max_output is not None:
            argv.append(str(max_output))
        proc = _run_node(argv, timeout=120)
        if proc.returncode != 0:
            err = proc.stderr.decode("utf-8", "replace")
            if "ERR_BUFFER_TOO_LARGE" in err or "exceeds the maximum" in err:
                raise ThemePkgError("too_large", "解压超出 maxOutput 限制")
            raise ThemePkgError("integrity_failed", "node zlib 失败: %s" % err.strip()[:200])
        return dst.read_bytes()
    finally:
        src.unlink(missing_ok=True)
        dst.unlink(missing_ok=True)


def compress_bytes(data, fmt):
    if fmt not in COMPRESSION_EXT:
        raise ThemePkgError("bad_usage", "不支持的压缩格式: %s（仅 br|gzip）" % fmt)
    return _node_zlib("c", fmt, data)


def decompress_bytes(data, fmt, max_output=None):
    return _node_zlib("d", fmt, data, max_output=max_output)


def node_syntax_check(path):
    proc = _run_node(["--check", str(path)], timeout=60)
    if proc.returncode != 0:
        raise ThemePkgError("syntax_error", "node --check 失败: %s" % proc.stderr.decode("utf-8", "replace")[:400])


def node_vm_factory_check(path):
    """空沙箱求值包文件：完成值必须是工厂函数，且沙箱零全局泄漏（不执行包体）。"""
    script = (
        "const fs=require('fs'),vm=require('vm');"
        "const sb={};vm.createContext(sb);"
        "const f=vm.runInNewContext(fs.readFileSync(process.argv[1],'utf8'),sb,{filename:process.argv[1]});"
        "if(typeof f!=='function'){console.error('completion value is '+typeof f);process.exit(3);}"
        "const leak=Object.getOwnPropertyNames(sb);"
        "if(leak.length){console.error('global leak: '+leak.join(','));process.exit(4);}"
        "process.stdout.write('ok');"
    )
    proc = _run_node(["-e", script, str(path)], timeout=60)
    if proc.returncode != 0:
        raise ThemePkgError("package_invalid", "vm 工厂校验失败: %s" % proc.stderr.decode("utf-8", "replace")[:400])


def node_extract_schema(config_path, spec_fn="zuSnowSettingsSpec"):
    """node vm 执行 01-config.js，取 <spec_fn>() 输出（不落盘、不进包）。"""
    script = (
        "const fs=require('fs'),vm=require('vm');"
        "const fn=process.argv[2];"
        "const sb={};vm.createContext(sb);"
        "vm.runInContext(fs.readFileSync(process.argv[1],'utf8'),sb,{filename:process.argv[1]});"
        "const spec=vm.runInContext('typeof '+fn+'===\"function\"?'+fn+'():null',sb);"
        "if(!spec){console.error(fn+'() 未返回对象');process.exit(3);}"
        "process.stdout.write(JSON.stringify(spec));"
    )
    proc = _run_node(["-e", script, str(config_path), spec_fn], timeout=60)
    if proc.returncode != 0:
        raise ThemePkgError("schema_extract_failed", "提取 %s 失败: %s"
                            % (spec_fn, proc.stderr.decode("utf-8", "replace")[:400]))
    try:
        return json.loads(proc.stdout.decode("utf-8"))
    except ValueError as exc:
        raise ThemePkgError("schema_extract_failed", "%s 输出非 JSON: %s" % (spec_fn, exc)) from None


# --------------------------------------------------------------------------
# 包声明与拼装（§3.1 工厂格式）
# --------------------------------------------------------------------------

PACKAGES = [
    {"id": "pixi", "version": "8.23.0", "hostApi": 1, "deps": [], "kind": "pixi"},
    {"id": "fx", "version": "1.1.0", "hostApi": 1, "deps": ["pixi@8.23.0"], "kind": "layers",
     "layers": FX_LAYERS, "index": "src/theme-engine/index.js",
     "exports": ["raxCreateThemeFxRuntime", "raxCreateShaderLayer", "raxCreateSurfaceRegistry", "raxCreateInstancedQuadBatch"]},
    {"id": "snowtale", "version": "1.6.0", "hostApi": 1,
     "deps": ["pixi@8.23.0", "fx@1.1.0", "snowtale.schema@1.2.0"], "kind": "files",
     # prefix＝与 Core 共享源码的文件（外部冲突探测）：进 overlay 供面板预检，同时内联进包。
     "prefix": "src/overlay/05-theme-external.js", "dir": "src/theme-pack/snowtale"},
    {"id": "snowtale.schema", "version": "1.2.0", "hostApi": 1, "deps": [], "kind": "schema",
     "config": "src/theme-pack/snowtale/01-config.js", "specFn": "zuSnowSettingsSpec", "exports": ["schema"]},
    {"id": "frostrink", "version": "1.3.0", "hostApi": 1,
     "deps": ["frostrink.schema@1.1.0"], "kind": "files",
     "prefix": "src/overlay/05-theme-external.js", "dir": "src/theme-pack/frostrink"},
    {"id": "frostrink.schema", "version": "1.1.0", "hostApi": 1, "deps": [], "kind": "schema",
     "config": "src/theme-pack/frostrink/01-config.js", "specFn": "zuFrostRinkSettingsSpec", "exports": ["schema"]},
    {"id": "obsidian", "version": "1.1.0", "hostApi": 1,
     "deps": ["obsidian.schema@1.1.0"], "kind": "files",
     "prefix": "src/overlay/05-theme-external.js", "dir": "src/theme-pack/obsidian"},
    {"id": "obsidian.schema", "version": "1.1.0", "hostApi": 1, "deps": [], "kind": "schema",
     "config": "src/theme-pack/obsidian/01-config.js", "specFn": "zuObsidianSettingsSpec", "exports": ["schema"]},
    {"id": "fixture.rain", "version": "1.0.1", "hostApi": 1,
     "deps": ["pixi@8.23.0", "fx@1.1.0"], "kind": "files",
     "dir": "tests/fixtures/theme-pkg/fixture-rain"},
]

THEMES = [
    {"id": "snowtale", "entryPackage": "snowtale",
     "name": {"zh": "SnowTale · 冬日物语", "en": "SnowTale"}},
    {"id": "frostrink", "entryPackage": "frostrink",
     "name": {"zh": "FrostRink · 冰霜待机", "en": "FrostRink"}},
    {"id": "obsidian", "entryPackage": "obsidian",
     "name": {"zh": "Obsidian · 黑曜棱镜", "en": "Obsidian"}},
]


def _effective_version(pkg, overrides):
    return overrides.get(pkg["id"], pkg["version"])


def _root_or_checkout(root, rel):
    """先取 <root>/rel；vendor 输入（pixi IIFE/LICENSE 等）允许回退到工具自身 checkout。"""
    candidate = Path(root) / rel
    if candidate.exists():
        return candidate, "root"
    fallback = CHECKOUT_ROOT / rel
    if fallback.exists() and rel.startswith("src/theme-engine/vendor/"):
        return fallback, "checkout"
    return None, None


def _iter_layer_parts(layer_dir):
    if not layer_dir.is_dir():
        return []
    strays = sorted(p.name for p in layer_dir.glob("*.js") if p.is_file() and not PART_RE.match(p.name))
    if strays:
        raise ThemePkgError("package_invalid", "%s 下存在不匹配命名 NN-*.js / *.js 的文件: %s"
                            % (layer_dir, ", ".join(strays)))
    parts = sorted(p for p in layer_dir.iterdir() if p.is_file() and PART_RE.match(p.name))
    for sub in sorted(p for p in layer_dir.iterdir() if p.is_dir()):
        parts.extend(sorted(p for p in sub.glob("*.js") if p.is_file()))
    return parts


def _read_source(rel, root):
    path, source_root = _root_or_checkout(root, rel)
    if path is None:
        raise ThemePkgError("source_missing", "缺少源文件: %s" % rel)
    data = path.read_bytes()
    if not data:
        raise ThemePkgError("package_invalid", "源文件为空: %s" % rel)
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ThemePkgError("package_invalid", "源文件非 UTF-8: %s: %s" % (rel, exc)) from None
    if b"\r\n" in data:
        raise ThemePkgError("package_invalid", "源文件含 CRLF: %s" % rel)
    return text, path, source_root


def wrap_package(pkg_id, version, body, export_lines=()):
    chunks = ["/* raxbox-theme-pkg %s@%s */\n" % (pkg_id, version),
              "(function (__raxRequire, __raxExports) {\n\"use strict\";\n", body.rstrip("\n"), "\n"]
    for line in export_lines:
        chunks.append(line.rstrip("\n") + "\n")
    chunks.append("})\n")
    return "".join(chunks).encode("utf-8")


def assemble_package_bytes(root, pkg, version):
    """按 §3.1 拼装包原始字节；返回 (bytes, files_rel, source_root)。"""
    kind = pkg["kind"]
    if kind == "pixi":
        iife_path, source_root = _root_or_checkout(root, "src/theme-engine/vendor/pixi.js/8.23.0/rax-pixi.iife.js")
        license_path, _ = _root_or_checkout(root, "src/theme-engine/vendor/pixi.js/8.23.0/LICENSE")
        if iife_path is None or license_path is None:
            raise ThemePkgError("source_missing", "vendored Pixi 缺失（rax-pixi.iife.js / LICENSE）")
        iife = iife_path.read_text(encoding="utf-8")
        license_text = license_path.read_text(encoding="utf-8").rstrip("\n")
        indent = "\n".join(" * " + line if line else " *" for line in license_text.splitlines())
        header = (
            "/*\n"
            " * PixiJS v8.23.0 <https://github.com/pixijs/pixijs> - bundled from the pinned npm\n"
            " * tarball dist/pixi.min.mjs (vendored at src/theme-engine/vendor/pixi.js/8.23.0/).\n"
            " * MIT License, embedded verbatim as the license requires:\n"
            " *\n"
            + indent + "\n"
            " */\n"
        )
        body = (
            header
            + "var RaxPixi = (function () {\n"
            + iife.rstrip("\n") + "\n"
            + "  return typeof RaxPixi !== 'undefined' ? RaxPixi : {};\n"
            "})();\n"
        )
        export_lines = ["__raxExports.%s = RaxPixi.%s;" % (name, name) for name in PIXI_EXPORTS]
        return wrap_package(pkg["id"], version, body, export_lines), \
            ["src/theme-engine/vendor/pixi.js/8.23.0/rax-pixi.iife.js"], source_root

    if kind == "layers":
        chunks = []
        files = []
        source_root = "root"
        base = "src/theme-engine"
        for layer in pkg["layers"]:
            layer_dir = Path(root) / base / layer
            for part in _iter_layer_parts(layer_dir):
                rel = "%s/%s/%s" % (base, layer, part.name)
                text, _path, source_root = _read_source(rel, root)
                stripped = decomment_js(text)
                chunks.append(stripped if stripped.endswith("\n") else stripped + "\n")
                files.append(rel)
        index_rel = pkg["index"]
        index_dir = Path(root) / index_rel
        if not index_dir.is_file():
            index_dir, source_root = _root_or_checkout(root, index_rel)
        if index_dir is None or not Path(index_dir).is_file():
            raise ThemePkgError("source_missing", "缺少 fx 入口: %s" % index_rel)
        text = Path(index_dir).read_text(encoding="utf-8")
        if b"\r\n" in text.encode("utf-8"):
            raise ThemePkgError("package_invalid", "fx 入口含 CRLF")
        stripped = decomment_js(text)
        chunks.append(stripped if stripped.endswith("\n") else stripped + "\n")
        files.append(index_rel)
        export_lines = ["__raxExports.%s = %s;" % (name, name) for name in pkg["exports"]]
        return wrap_package(pkg["id"], version, "".join(chunks), export_lines), files, source_root

    if kind == "files":
        chunks = []
        files = []
        source_root = "root"
        shared_rel = pkg.get("prefix")
        if shared_rel:   # 共享源码前置（去注释），包内不得另存副本
            text, _path, source_root = _read_source(shared_rel, root)
            stripped = decomment_js(text)
            chunks.append(stripped if stripped.endswith("\n") else stripped + "\n")
            files.append(shared_rel)
        src_dir = Path(root) / pkg["dir"]
        if not src_dir.is_dir():
            raise ThemePkgError("source_missing", "缺少包源码目录: %s" % pkg["dir"])
        strays = sorted(p.name for p in src_dir.glob("*.js") if p.is_file() and not PART_RE.match(p.name))
        if strays:
            raise ThemePkgError("package_invalid", "%s 下存在不匹配分片命名的文件: %s" % (src_dir, ", ".join(strays)))
        for part in sorted(p for p in src_dir.iterdir() if p.is_file() and PART_RE.match(p.name)):
            rel = "%s/%s" % (pkg["dir"], part.name)
            text, _path, source_root = _read_source(rel, root)
            stripped = decomment_js(text)
            chunks.append(stripped if stripped.endswith("\n") else stripped + "\n")
            files.append(rel)
        return wrap_package(pkg["id"], version, stamp_entry_version("".join(chunks), version, pkg["id"])), \
            files, source_root

    if kind == "schema":
        config_rel = pkg["config"]
        path, source_root = _root_or_checkout(root, config_rel)
        if path is None:
            raise ThemePkgError("source_missing", "缺少设置结构描述源: %s" % config_rel)
        spec = node_extract_schema(path, pkg.get("specFn", "zuSnowSettingsSpec"))
        json_text = json.dumps(spec, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        body = "__raxExports.schema = %s;\n" % json_text
        return wrap_package(pkg["id"], version, body, []), [config_rel], source_root

    raise ThemePkgError("bad_usage", "未知包 kind: %s" % kind)


def stamp_entry_version(body, version, pkg_id):
    """把入口包源里的 `var PKG_VERSION = "x.y.z";` 改写为本次构建版本；返回改写后的正文。

    pkg.version 与 activate 的 boot.version 校验共用这一处声明，--version 前移时两者同步变化，
    新版本主题才不会在载入时自拒（写死版本号的包在 1.0.1 锁下会抛 unknown theme）。
    声明多于一处即拒；没有声明的包原样返回（由 build_all 对主题入口包另行把关）。"""
    declared = ENTRY_VERSION_RE.findall(body)
    if len(declared) > 1:
        raise ThemePkgError("entry_version_mismatch", "入口包 %s 的版本声明多于一处（%s）" % (pkg_id, ", ".join(declared)))
    if not declared:
        return body
    return ENTRY_VERSION_RE.sub('var PKG_VERSION = "%s";' % version, body)


def validate_package_bytes(path):
    node_syntax_check(path)
    node_vm_factory_check(path)


# --------------------------------------------------------------------------
# 依赖闭包与拓扑
# --------------------------------------------------------------------------

def _idver(pkg_id, version):
    return "%s@%s" % (pkg_id, version)


def _parse_idver(text):
    at = text.rfind("@")
    if at <= 0:
        raise ThemePkgError("catalog_invalid", "非法 id@version: %s" % text)
    pkg_id, version = text[:at], text[at + 1:]
    if not ID_RE.fullmatch(pkg_id) or not VER_RE.fullmatch(version):
        raise ThemePkgError("catalog_invalid", "非法 id@version: %s" % text)
    return pkg_id, version


def _closure(entry, by_idver, seen=None):
    seen = set(seen or [])
    stack = [entry]
    closed = set()
    while stack:
        current = stack.pop()
        if current in closed:
            continue
        closed.add(current)
        if current not in by_idver:
            raise ThemePkgError("catalog_invalid", "依赖缺失: %s" % current)
        for dep in by_idver[current]["deps"]:
            if dep in closed:
                continue
            if dep in seen:
                raise ThemePkgError("catalog_invalid", "依赖环: %s -> %s" % (entry, dep))
            stack.append(dep)
    return closed


def _topo_order(closed, by_idver):
    ready = sorted(node for node in closed if not (set(by_idver[node]["deps"]) & closed))
    order = []
    remaining = set(closed)
    placed = set()
    while remaining:
        if not ready:
            raise ThemePkgError("catalog_invalid", "依赖环: %s" % ", ".join(sorted(remaining)))
        node = ready.pop(0)
        order.append(node)
        remaining.discard(node)
        placed.add(node)
        ready.extend(sorted(
            n for n in remaining
            if n not in ready and set(by_idver[n]["deps"]) & closed <= placed))
    return order


# --------------------------------------------------------------------------
# build：对象落盘 + build-map + 静态目录回填
# --------------------------------------------------------------------------

def _resolve_sources(pkg, root):
    """返回缺失原因或 None；kind=files 时只认 <root>，kind=pixi 允许 checkout 回退。"""
    kind = pkg["kind"]
    if kind == "pixi":
        iife, _ = _root_or_checkout(root, "src/theme-engine/vendor/pixi.js/8.23.0/rax-pixi.iife.js")
        license_path, _ = _root_or_checkout(root, "src/theme-engine/vendor/pixi.js/8.23.0/LICENSE")
        if iife is None or license_path is None:
            return "missing sources: src/theme-engine/vendor/pixi.js/8.23.0/{rax-pixi.iife.js,LICENSE}"
        return None
    if kind == "layers":
        base = Path(root) / "src" / "theme-engine"
        if not base.is_dir():
            return "missing sources: src/theme-engine/"
        found = any(_iter_layer_parts(base / layer) for layer in pkg["layers"])
        if not found or not (base / "index.js").is_file():
            return "missing sources: src/theme-engine/{%s}/或 index.js" % ",".join(pkg["layers"])
        return None
    if kind == "files":
        shared = pkg.get("prefix")
        if shared and not (Path(root) / shared).is_file():
            return "missing sources: %s" % shared
        if not (Path(root) / pkg["dir"]).is_dir():
            return "missing sources: %s" % pkg["dir"]
        return None
    if kind == "schema":
        if not (Path(root) / pkg["config"]).is_file():
            return "missing sources: %s" % pkg["config"]
        return None
    return "unknown kind"


def build_all(root, compression="br", overrides=None, out_dir=None, quiet=False):
    """构建全部可构建包；返回 (packages, themes, skipped)。压缩经 node zlib。"""
    overrides = overrides or {}
    require_node()
    packages = []
    skipped = []
    by_idver = {}
    for pkg in PACKAGES:
        version = _effective_version(pkg, overrides)
        if not VER_RE.fullmatch(version):
            raise ThemePkgError("bad_usage", "非法版本 %s@%s（%s）" % (pkg["id"], version, THEME_VERSION_FLAG_NOTE))
        missing = _resolve_sources(pkg, root)
        if missing:
            skipped.append({"id": pkg["id"], "version": version, "reason": missing})
            if not quiet:
                print("SKIP %s@%s: %s" % (pkg["id"], version, missing))
            continue
        raw, files, source_root = assemble_package_bytes(root, pkg, version)
        if any(theme["entryPackage"] == pkg["id"] for theme in THEMES):
            # 主题入口包必须带且只带一处版本声明，且盖戳后自报的就是本次构建版本：
            # 包的 activate 校验 boot.version === pkg.version，两者漂移会让已安装主题在载入时自拒。
            stamped = re.findall(rb'^var PKG_VERSION = "([^"]+)";$', raw, re.M)
            if stamped != [version.encode("ascii")]:
                raise ThemePkgError("entry_version_mismatch", "入口包 %s 的版本声明为 %s，应恰为一处且等于构建版本 %s"
                                    % (pkg["id"], b",".join(stamped).decode("ascii") or None, version))
        entry = {
            "id": pkg["id"], "version": version, "hostApi": pkg["hostApi"],
            "deps": [_idver(dep_id, overrides.get(dep_id, dep_version))
                     for dep_id, dep_version in ( _parse_idver(d) for d in pkg["deps"])],
            "format": FORMAT_SUPPORTED, "compression": compression,
            "rawBytes": len(raw), "rawSha256": sha256_hex(raw),
            "files": files, "sourceRoot": source_root,
        }
        entry["assetName"] = entry["rawSha256"] + COMPRESSION_EXT[compression]
        compressed = compress_bytes(raw, compression)
        entry["compressedBytes"] = len(compressed)
        entry["compressedSha256"] = sha256_hex(compressed)
        if len(raw) > PACKAGE_MAX_BYTES or len(compressed) > PACKAGE_MAX_BYTES:
            raise ThemePkgError("too_large", "包超过 8 MiB 上限: %s@%s" % (pkg["id"], version))
        packages.append(entry)
        by_idver[_idver(pkg["id"], version)] = entry
        if out_dir is not None:
            atomic_write_bytes(Path(out_dir) / "objects" / entry["assetName"], compressed)
        if not quiet:
            print("%s@%s raw=%d %s=%d -> objects/%s"
                  % (pkg["id"], version, len(raw), compression, len(compressed), entry["assetName"]))
    themes = []
    for theme in THEMES:
        entry_id = _idver(theme["entryPackage"], _effective_version(
            {"id": theme["entryPackage"], "version": _pkg_decl_version(theme["entryPackage"])}, overrides))
        if entry_id not in by_idver:
            skipped.append({"id": "theme:" + theme["id"], "version": None,
                            "reason": "entry package 不可构建: %s" % entry_id})
            if not quiet:
                print("SKIP theme %s: entry %s 不可构建" % (theme["id"], entry_id))
            continue
        closed = _closure(entry_id, by_idver)
        order = _topo_order(closed, by_idver)
        themes.append({
            "id": theme["id"], "version": by_idver[entry_id]["version"],
            "hostApi": by_idver[entry_id]["hostApi"], "entry": entry_id,
            "packages": order,
            "name": dict(theme["name"]),
            "rawBytes": sum(by_idver[node]["rawBytes"] for node in order),
            "compressedBytes": sum(by_idver[node]["compressedBytes"] for node in order),
        })
    return packages, themes, skipped


def _pkg_decl_version(pkg_id):
    for pkg in PACKAGES:
        if pkg["id"] == pkg_id:
            return pkg["version"]
    raise ThemePkgError("bad_usage", "未声明的包: %s" % pkg_id)


def build_map_bytes(packages, themes, skipped, compression):
    doc = {
        "schema": 1,
        "tool": "scripts/theme_pkg.py",
        "compression": compression,
        "packages": sorted(packages, key=lambda p: (p["id"], p["version"])),
        "themes": sorted(themes, key=lambda t: t["id"]),
        "skipped": sorted(skipped, key=lambda s: (s["id"], str(s["version"]))),
    }
    return _canonical_json_bytes(doc) + b"\n"


CATALOG_SOURCES = ("src/overlay/05-theme-catalog.js", "src/theme-contract.cjs")


def backfill_catalog_js(root, themes, quiet=False):
    """把各主题闭包的 raw/compressed 总和回填进两份静态目录（渲染端 05-theme-catalog.js 与
    主进程 src/theme-contract.cjs）；两份必须同值（tests/theme-catalog.test.cjs 深相等对账）。
    文件缺失则跳过。回填 contract 后需重跑 scripts/build_theme.py 生成运行目录副本。"""
    changed = False
    for rel in CATALOG_SOURCES:
        path = Path(root) / rel
        if not path.is_file():
            if not quiet:
                print("backfill: 跳过（不存在 %s）" % rel)
            continue
        text = path.read_text(encoding="utf-8")
        for theme in themes:
            pattern = re.compile(
                r'(id:\s*"%s"[\s\S]*?bytes:\s*\{\s*raw:\s*)(\d+)(\s*,\s*compressed:\s*)(\d+)(\s*\})'
                % re.escape(theme["id"]))
            match = pattern.search(text)
            if not match:
                if not quiet:
                    print("backfill: 跳过（%s 里找不到 %s 的 bytes 字段）" % (rel, theme["id"]))
                continue
            replaced = (match.group(1) + str(theme["rawBytes"]) + match.group(3)
                        + str(theme["compressedBytes"]) + match.group(5))
            if match.group(0) != replaced:
                text = text[:match.start()] + replaced + text[match.end():]
                changed = True
            if not quiet:
                print("backfill: %s -> %s (raw=%d, compressed=%d)"
                      % (theme["id"], rel, theme["rawBytes"], theme["compressedBytes"]))
        if text != path.read_text(encoding="utf-8"):
            atomic_write_text(path, text)
    return changed


def cmd_build(args):
    compression = args.get("--compression", "br")
    if compression not in COMPRESSION_EXT:
        print("theme_pkg build: --compression 仅支持 br|gzip", file=sys.stderr)
        return 2
    overrides = {}
    for pair in args.get("--version", []):
        if "=" not in pair:
            print("theme_pkg build: %s（收到 %r）" % (THEME_VERSION_FLAG_NOTE, pair), file=sys.stderr)
            return 2
        pkg_id, version = pair.split("=", 1)
        if not any(p["id"] == pkg_id for p in PACKAGES) or not VER_RE.fullmatch(version):
            print("theme_pkg build: --version %r 非法（包未声明或版本格式不符）" % pair, file=sys.stderr)
            return 2
        overrides[pkg_id] = version
    root = Path(args["--root"]).resolve()
    if not root.is_dir():
        print("theme_pkg build: --root 不存在: %s" % root, file=sys.stderr)
        return 2
    out = Path(args.get("--out", str(root / "dist" / "theme"))).resolve()
    try:
        (out / "objects").mkdir(parents=True, exist_ok=True)
        packages, themes, skipped = build_all(root, compression, overrides, out_dir=out)
        atomic_write_bytes(out / "build-map.json", build_map_bytes(packages, themes, skipped, compression))
        # --no-backfill：只读构建（测试对着真实仓库构建时不许改工作树；目录字节是否同步由测试显式断言）
        if not args.get("--no-backfill"):
            backfill_catalog_js(root, themes)
    except ThemePkgError as exc:
        print("theme_pkg build: [%s] %s" % (exc.code, exc), file=sys.stderr)
        return 1
    total_raw = sum(p["rawBytes"] for p in packages)
    total_comp = sum(p["compressedBytes"] for p in packages)
    print("build: %d 包（skip %d）raw 合计 %d B，%s 合计 %d B -> %s"
          % (len(packages), len(skipped), total_raw, compression, total_comp, out))
    return 0


# --------------------------------------------------------------------------
# catalog：清单原始字节
# --------------------------------------------------------------------------

def load_build_map(build_dir):
    path = Path(build_dir) / "build-map.json"
    if not path.is_file():
        raise ThemePkgError("build_map_missing", "缺少 %s（先运行 build）" % path)
    return json.loads(path.read_text(encoding="utf-8"))


def generate_catalog(root, build_dir, sequence, channel, now_dt, include_fixtures=False):
    """只用 build 产物生成清单原始字节（§4.1）。返回 (obj, raw_bytes)。"""
    bmap = load_build_map(build_dir)
    by_idver = {_idver(p["id"], p["version"]): p for p in bmap["packages"]}
    themes = []
    package_ids = set()
    for theme in THEMES:
        entry_candidates = [node for node in by_idver if node.split("@", 1)[0] == theme["entryPackage"]]
        if not entry_candidates:
            continue
        if theme["entryPackage"].startswith("fixture.") and not include_fixtures:
            continue
        entry = sorted(entry_candidates)[0]
        closed = _closure(entry, by_idver)
        order = _topo_order(closed, by_idver)
        themes.append({
            "id": theme["id"], "version": by_idver[entry]["version"],
            "hostApi": by_idver[entry]["hostApi"], "entry": entry,
            "packages": order, "name": dict(theme["name"]),
            "rawBytes": sum(by_idver[node]["rawBytes"] for node in order),
            "compressedBytes": sum(by_idver[node]["compressedBytes"] for node in order),
        })
        package_ids.update(order)
    if not themes:
        raise ThemePkgError("catalog_empty", "没有可发布主题（包未构建齐：检查 build 输出的 SKIP）")
    issued = now_dt
    expires = issued + CATALOG_TTL
    packages_out = []
    for node in sorted(package_ids):
        p = by_idver[node]
        packages_out.append({
            "id": p["id"], "version": p["version"], "hostApi": p["hostApi"], "deps": p["deps"],
            "format": p["format"], "compression": p["compression"], "assetName": p["assetName"],
            "compressedBytes": p["compressedBytes"], "compressedSha256": p["compressedSha256"],
            "rawBytes": p["rawBytes"], "rawSha256": p["rawSha256"],
        })
        obj_path = Path(build_dir) / "objects" / p["assetName"]
        if not obj_path.is_file():
            raise ThemePkgError("build_map_missing", "对象缺失: %s（先运行 build）" % p["assetName"])
        if sha256_hex(obj_path.read_bytes()) != p["compressedSha256"]:
            raise ThemePkgError("integrity_failed", "对象摘要与 build-map 不符: %s" % p["assetName"])
    catalog = {
        "schema": 1, "channel": channel, "sequence": sequence,
        "issuedAt": issued.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "expiresAt": expires.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "themes": themes, "packages": packages_out,
    }
    return catalog, _canonical_json_bytes(catalog)


def _parse_iso_time(text, field):
    if not isinstance(text, str) or not ISO_TIME_RE.fullmatch(text):
        raise ThemePkgError("catalog_invalid", "%s 不是 YYYY-MM-DDTHH:MM:SSZ: %r" % (field, text))
    try:
        return datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError as exc:
        raise ThemePkgError("catalog_invalid", "%s 不是合法时间: %s" % (field, exc)) from None


# --------------------------------------------------------------------------
# §4.4 validateCatalog
# --------------------------------------------------------------------------

def _safe_pos_int(value):
    return (isinstance(value, int) and not isinstance(value, bool)
            and 0 < value <= SAFE_INT_MAX)


def validate_catalog(catalog, trust, now_dt, state_dir=None):
    """返回 (reject_code|None, reasons, theme_marks)；theme_marks=[(theme_id, code)]。"""
    reasons = []
    theme_marks = []

    def invalid(message):
        return "catalog_invalid", reasons + [message], list(theme_marks)

    if not isinstance(catalog, dict):
        return "catalog_invalid", ["清单顶层不是对象"], []
    if catalog.get("schema") != 1:
        return "catalog_invalid", ["schema !== 1"], []
    if catalog.get("channel") != trust.get("channel"):
        return "catalog_invalid", ["channel %r 与信任根渠道 %r 不符" % (catalog.get("channel"), trust.get("channel"))], []
    sequence = catalog.get("sequence")
    if not isinstance(sequence, int) or isinstance(sequence, bool) or sequence < 1 or sequence > SAFE_INT_MAX:
        return "catalog_invalid", ["sequence 不是 ≥1 的安全整数"], []

    issued = _parse_iso_time(catalog.get("issuedAt"), "issuedAt")
    expires = _parse_iso_time(catalog.get("expiresAt"), "expiresAt")
    if expires <= issued:
        return "catalog_invalid", ["expiresAt <= issuedAt"], []
    if issued > now_dt + timedelta(minutes=5):
        return "catalog_invalid", ["issuedAt 在 now+5min 之后"], []

    packages = catalog.get("packages")
    themes = catalog.get("themes")
    if not isinstance(packages, list) or not packages or not isinstance(themes, list):
        return "catalog_invalid", ["packages/themes 必须是非空数组"], []

    allowed_pkg_keys = {"id", "version", "hostApi", "deps", "format", "compression", "assetName",
                        "compressedBytes", "compressedSha256", "rawBytes", "rawSha256"}
    allowed_theme_keys = {"id", "version", "hostApi", "entry", "packages", "name", "rawBytes", "compressedBytes"}
    by_idver = {}
    seen_assets = set()
    unsupported_packages = set()
    for p in packages:
        if not isinstance(p, dict):
            return invalid("packages[i] 不是对象")
        extra = set(p.keys()) - allowed_pkg_keys
        if extra:
            return invalid("packages[i] 存在未声明键: %s" % ",".join(sorted(extra)))
        pkg_id, version = p.get("id"), p.get("version")
        if not isinstance(pkg_id, str) or not ID_RE.fullmatch(pkg_id):
            return invalid("包 id 非法: %r" % (pkg_id,))
        if not isinstance(version, str) or not VER_RE.fullmatch(version):
            return invalid("包版本非法: %r" % (version,))
        node = _idver(pkg_id, version)
        if node in by_idver:
            return invalid("包 id@version 重复: %s" % node)
        if not _safe_pos_int(p.get("hostApi")):
            return invalid("包 hostApi 非法: %s@%s" % node)
        deps = p.get("deps")
        if not isinstance(deps, list) or any(not isinstance(d, str) for d in deps):
            return invalid("deps 非法: %s" % node)
        if p.get("format") != FORMAT_SUPPORTED:
            unsupported_packages.add(node)
        compression = p.get("compression")
        if compression not in COMPRESSION_EXT:
            unsupported_packages.add(node)
        else:
            if not isinstance(p.get("assetName"), str) or p["assetName"] != p.get("rawSha256") + COMPRESSION_EXT[compression]:
                return invalid("assetName 不等于 <rawSha256>.<%s>: %s" % (compression, node))
        for field in ("rawSha256", "compressedSha256"):
            if not isinstance(p.get(field), str) or not HEX64_RE.fullmatch(p[field]):
                return invalid("%s 不是 64 位小写十六进制: %s" % (field, node))
        for field in ("rawBytes", "compressedBytes"):
            if not _safe_pos_int(p.get(field)):
                return invalid("%s 不是正安全整数: %s" % (field, node))
            if p[field] > PACKAGE_MAX_BYTES:
                return invalid("%s 超过 8 MiB: %s" % (field, node))
        if p["assetName"] in seen_assets:
            return invalid("assetName 重复: %s" % p["assetName"])
        seen_assets.add(p["assetName"])
        by_idver[node] = p

    versions_by_id = {}
    for node in by_idver:
        pkg_id, version = node.split("@", 1)
        versions_by_id.setdefault(pkg_id, set()).add(version)
    for pkg_id, versions in sorted(versions_by_id.items()):
        if len(versions) > 1:
            return "catalog_invalid", ["同一包 id 出现两个版本（歧义）: %s -> %s" % (pkg_id, ",".join(sorted(versions)))], []

    for node, p in by_idver.items():
        for dep in p["deps"]:
            try:
                _parse_idver(dep)
            except ThemePkgError as exc:
                return invalid("deps 条目非法: %s: %s" % (node, exc))
            if dep not in by_idver:
                return invalid("依赖缺失: %s 需要 %s" % (node, dep))
    # 依赖环
    for node in by_idver:
        try:
            _closure(node, by_idver)
        except ThemePkgError as exc:
            return invalid(str(exc))

    theme_ids = set()
    for t in themes:
        if not isinstance(t, dict):
            return invalid("themes[i] 不是对象")
        extra = set(t.keys()) - allowed_theme_keys
        if extra:
            return invalid("themes[i] 存在未声明键: %s" % ",".join(sorted(extra)))
        tid = t.get("id")
        if not isinstance(tid, str) or not ID_RE.fullmatch(tid) or tid.startswith("builtin."):
            return invalid("主题 id 非法: %r" % (tid,))
        if tid in theme_ids:
            return invalid("主题 id 重复: %s" % tid)
        theme_ids.add(tid)
        entry = t.get("entry")
        if not isinstance(entry, str):
            return invalid("entry 非法: %s" % tid)
        pkg_list = t.get("packages")
        if not isinstance(pkg_list, list) or any(not isinstance(x, str) for x in pkg_list):
            return invalid("packages 非法: %s" % tid)
        if len(set(pkg_list)) != len(pkg_list):
            return invalid("主题闭包含重复条目: %s" % tid)
        if entry not in by_idver:
            return invalid("入口不在 packages: %s" % tid)
        closed = set(pkg_list)
        try:
            expected = _closure(entry, by_idver)
        except ThemePkgError as exc:
            return invalid("%s: %s" % (tid, exc))
        if closed != expected:
            return invalid("packages 与依赖闭包不相等: %s" % tid)
        closure_ids = set(node.split("@", 1)[0] for node in closed)
        if len(closure_ids) != len(closed):
            return invalid("主题闭包同一包 id 出现两个版本（歧义）: %s" % tid)
        if not _safe_pos_int(t.get("hostApi")):
            return invalid("主题 hostApi 非法: %s" % tid)
        if t.get("version") != entry.split("@", 1)[1]:
            return invalid("主题 version 与入口包版本不一致: %s" % tid)
        if not isinstance(t.get("name"), dict):
            return invalid("主题 name 非法: %s" % tid)
        if not _safe_pos_int(t.get("rawBytes")) or not _safe_pos_int(t.get("compressedBytes")):
            return invalid("主题字节数非法: %s" % tid)
        if t["hostApi"] not in HOST_API_SUPPORTED:
            theme_marks.append((tid, "unsupported_host_api"))
            continue
        bad = sorted(node for node in closed if node in unsupported_packages)
        if bad:
            theme_marks.append((tid, "unsupported_format"))
            continue

    # —— 状态类规则（需要已接受清单/锁） ——
    state_nodes = {}
    state_catalogs = {}   # sequence -> sha256(raw catalog bytes)
    max_sequence = 0
    if state_dir is not None:
        cat_dir = Path(state_dir) / "catalog"
        if cat_dir.is_dir():
            for cat_path in sorted(cat_dir.glob("*.json")):
                try:
                    raw = cat_path.read_bytes()
                    doc = json.loads(raw.decode("utf-8"))
                except Exception:
                    continue
                seq = doc.get("sequence")
                if isinstance(seq, int) and not isinstance(seq, bool):
                    state_catalogs[seq] = sha256_hex(raw)
                    max_sequence = max(max_sequence, seq)
                    for p in doc.get("packages", []):
                        if isinstance(p, dict) and "id" in p and "version" in p:
                            state_nodes[_idver(p["id"], p["version"])] = p.get("rawSha256")
        locks_dir = Path(state_dir) / "locks"
        if locks_dir.is_dir():
            for lock_path in sorted(locks_dir.glob("*.json")):
                try:
                    lock = json.loads(lock_path.read_text(encoding="utf-8"))
                except Exception:
                    continue
                for p in lock.get("packages", []):
                    if isinstance(p, dict) and "id" in p and "version" in p:
                        state_nodes.setdefault(_idver(p["id"], p["version"]), p.get("rawSha256"))

    for node, p in by_idver.items():
        if node in state_nodes and state_nodes[node] != p["rawSha256"]:
            return "version_conflict", ["同版本不同内容: %s（已接受 rawSha256 与本清单不符）" % node], []

    if now_dt > expires:
        return "expired_catalog", ["now > expiresAt（只拦新安装，已验证锁离线运行不受影响）"], []

    raw_digest = catalog.get("_rawSha256")   # 由调用方注入（sha256(原始字节)）
    if sequence in state_catalogs:
        if raw_digest is None:
            return None, reasons, theme_marks
        if state_catalogs[sequence] != raw_digest:
            return "replayed_catalog", ["序号 %d 相同但摘要不同" % sequence], []
        if sequence < max_sequence:   # 旧清单原样重放（与运行侧 accept() 同口径：低于已接受最高序号即回放）
            return "replayed_catalog", ["序号 %d 的旧清单已被更高序号 %d 取代" % (sequence, max_sequence)], []
        return None, [], []               # 幂等：同序号同摘要且就是已接受最高序号
    if sequence <= max_sequence:
        return "replayed_catalog", ["序号 %d 低于已接受最高序号 %d 且无同序号清单" % (sequence, max_sequence)], []

    return None, reasons, theme_marks


# --------------------------------------------------------------------------
# 清单校验（§4.4）与 dry-run
# --------------------------------------------------------------------------

def verify_catalog(catalog_bytes, trust, now_dt, state_dir=None, write_state=False,
                   label="catalog"):
    """按客户端口径校验清单原始字节。返回 (exit_code, lines)。exit_code: 0 通过（含幂等）、1 拒绝。"""
    lines = []
    raw = catalog_bytes
    if len(raw) > CATALOG_MAX_BYTES:
        return 1, ["REJECT catalog_invalid: 清单原始字节 %d > %d B" % (len(raw), CATALOG_MAX_BYTES)]
    try:
        catalog = parse_catalog_strict(raw.decode("utf-8"))
    except (UnicodeDecodeError, ThemePkgError) as exc:
        return 1, ["REJECT catalog_invalid: %s" % exc]
    catalog["_rawSha256"] = sha256_hex(raw)
    reject, reasons, theme_marks = validate_catalog(catalog, trust, now_dt, state_dir)
    if reject is None and catalog["_rawSha256"] == state_digest_for(catalog.get("sequence"), state_dir) \
            and state_dir is not None:
        lines.append("OK %s: 已是最新（序号 %d 相同且摘要相同，幂等，不重复落盘）" % (label, catalog.get("sequence")))
        return 0, lines
    if reject is not None:
        for reason in reasons:
            lines.append("REJECT %s: %s" % (reject, reason))
        for tid, code in theme_marks:
            lines.append("THEME-UNSUPPORTED %s: %s" % (tid, code))
        return 1, lines
    for tid, code in theme_marks:
        lines.append("THEME-UNSUPPORTED %s: %s（该主题不可安装，其余有效）" % (tid, code))
    if write_state and state_dir is not None:
        seq = catalog.get("sequence")
        cat_dir = Path(state_dir) / "catalog"
        atomic_write_bytes(cat_dir / ("%d.json" % seq), raw)
        lines.append("OK %s: 全部校验通过（sequence=%d, themes=%d）；清单落盘 %s"
                     % (label, seq, len(catalog.get("themes", [])), cat_dir / ("%d.json" % seq)))
    else:
        lines.append("OK %s: 全部校验通过（sequence=%d, themes=%d）"
                     % (label, catalog.get("sequence"), len(catalog.get("themes", []))))
    return 0, lines


def state_digest_for(sequence, state_dir):
    if state_dir is None:
        return None
    path = Path(state_dir) / "catalog" / ("%d.json" % sequence)
    if not path.is_file():
        return None
    try:
        return sha256_hex(path.read_bytes())
    except Exception:
        return None


def _split_https_url(url):
    """与客户端下载器同口径的 https URL 解析（src/domain-theme.cjs 的 pUrl）：无 userinfo、无 IPv6 字面量、
    主机 [A-Za-z0-9.-]{1,255}、端口缺省 443 且 ∈ [1,65535]。返回 (host, port)；不合规返回 None。"""
    m = re.match(r"^https://([^/?#]+)(?:[/?#]|$)", str(url or ""))
    if not m:
        return None
    authority = m.group(1)
    if "@" in authority or authority.startswith("["):
        return None
    i = authority.rfind(":")
    host = authority if i < 0 else authority[:i]
    ps = "" if i < 0 else authority[i + 1:]
    if not re.match(r"^[A-Za-z0-9.-]{1,255}$", host):
        return None
    if ps == "":
        return host, 443
    if not ps.isdigit() or len(ps) > 5:
        return None
    port = int(ps)
    return (host, port) if 0 < port < 65536 else None


def _hop_allowed(url, src_host, src_port, redirect_hosts):
    """specs §5 规则 1 的单跳判定（客户端 domain-theme 下载器同口径）：https、无 userinfo/IPv6、
    端口＝源 URL 的端口、主机 ∈ {源主机} ∪ 该源 redirectHosts。放行返回 None；违规抛 unsafe_redirect。
    白名单只来自信任根声明（不扩白名单）；错误信息只带主机名（不记录带时效的完整跳转地址）。"""
    got = _split_https_url(url)
    if got is None:
        raise ThemePkgError("unsafe_redirect", "跳转目标非 https 或主机/端口不合规（主机名略）")
    host, port = got
    allowed = {str(src_host).lower()}
    allowed.update(str(h).lower() for h in (redirect_hosts or []) if isinstance(h, str))
    if port != src_port:
        raise ThemePkgError("unsafe_redirect", "跳转端口 %d ≠ 源端口 %d" % (port, src_port))
    if host.lower() not in allowed:
        raise ThemePkgError("unsafe_redirect", "跳转主机不在许可列表：%s" % host)
    return None


class _LiveRedirectHandler(urllib.request.HTTPRedirectHandler):
    """urlopen 的重定向逐跳门（§5 规则 1）：每跳过 _hop_allowed，至多 3 跳（客户端同口径）。
    违规抛 ThemePkgError——fetch_live_catalog 原样透传（不得吞成 offline：错误原因要如实区分）。"""

    max_hops = 3

    def __init__(self, src_host, src_port, redirect_hosts):
        self.src_host = src_host
        self.src_port = src_port
        self.redirect_hosts = redirect_hosts or ()
        self.hops = 0

    def redirect_request(self, req, fp, code, msg, hdrs, newurl):
        self.hops += 1
        if self.hops > self.max_hops:
            raise ThemePkgError("unsafe_redirect", "重定向超过 %d 跳" % self.max_hops)
        _hop_allowed(newurl, self.src_host, self.src_port, self.redirect_hosts)
        return super().redirect_request(req, fp, code, msg, hdrs, newurl)


def _open_live(handler, url, timeout):
    """唯一联网点（仅 dry-run --live 经 fetch_live_catalog 到此；就地定义使其可 grep、可注入测试桩）。
    opener 只装 _LiveRedirectHandler 一道逐跳门（默认 opener 的其他 handler 不参与）。"""
    return urllib.request.build_opener(handler).open(url, timeout=timeout)


def fetch_live_catalog(trust):
    """发布门（§4.2）：拉线上现役清单原始字节，返回 (raw, url)。URL 取信任根第一个目录源的 catalog 模板并
    替换 <channel>。本文件唯一联网点在 _open_live（仅 dry-run --live 调用）；任何失败（网络、非 https、
    逐跳违规、超长、坏 JSON）都抛 ThemePkgError——调用方 fail closed，不带病发布。
    逐跳校验（06 额外审查项）：urllib 的默认 opener 会跟随任意跳转，这里改用装了 _LiveRedirectHandler 的
    opener——每跳 https＋许可主机＋端口恒等＋≤3 跳，与客户端下载器同规则；回执 url 恒为信任根模板 URL，
    不记录带时效的跳转地址。"""
    template = None
    for s in trust.get("sources") or []:
        if isinstance(s, dict) and isinstance(s.get("catalog"), str) and s["catalog"]:
            template = s["catalog"]
            break
    if not template:
        raise ThemePkgError("channel_unconfigured", "信任根没有目录源 URL")
    url = template.replace("<channel>", str(trust.get("channel") or "stable"))
    got = _split_https_url(url)
    if got is None:
        raise ThemePkgError("unsafe_redirect", "目录源非 https 或主机/端口不合规（主机名略）")
    src_host, src_port = got
    src = next((s for s in trust.get("sources") or [] if isinstance(s, dict) and s.get("catalog") == template), {})
    handler = _LiveRedirectHandler(src_host, src_port, src.get("redirectHosts"))
    try:
        with _open_live(handler, url, 15) as resp:
            raw = resp.read(CATALOG_MAX_BYTES + 1)
    except ThemePkgError:
        raise
    except Exception as exc:   # noqa: 网络/HTTP 类失败一律归并为发布门失败（offline）
        raise ThemePkgError("offline", "拉取失败：%s" % exc)
    if len(raw) > CATALOG_MAX_BYTES:
        raise ThemePkgError("too_large", "线上清单 %d B > 上限 %d B" % (len(raw), CATALOG_MAX_BYTES))
    return raw, url


def _parse_now(text):
    if text is None:
        return datetime.now(timezone.utc)
    try:
        return datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        raise ThemePkgError("bad_usage", "--now 需要 YYYY-MM-DDTHH:MM:SSZ 格式: %r" % text)


def cmd_catalog(args):
    root = Path(args.get("--root", ".")).resolve()
    build_dir = Path(args.get("--build-dir", str(root / "dist" / "theme"))).resolve()
    out_path = args.get("--out")
    sequence_text = args.get("--sequence")
    if not out_path or sequence_text is None:
        print("theme_pkg catalog: 需要 --root --build-dir --sequence N --out <file>", file=sys.stderr)
        return 2
    try:
        sequence = int(sequence_text)
    except ValueError:
        print("theme_pkg catalog: --sequence 需要整数", file=sys.stderr)
        return 2
    if sequence < 1 or sequence > SAFE_INT_MAX:
        print("theme_pkg catalog: --sequence 必须 ≥1", file=sys.stderr)
        return 2
    channel = args.get("--channel", CATALOG_CHANNEL_DEFAULT)
    try:
        now_dt = _parse_now(args.get("--now"))
        catalog, raw = generate_catalog(root, build_dir, sequence, channel, now_dt,
                                        include_fixtures="--include-fixtures" in args)
    except ThemePkgError as exc:
        print("theme_pkg catalog: [%s] %s" % (exc.code, exc), file=sys.stderr)
        return 1
    atomic_write_bytes(out_path, raw)
    print("catalog: %s（%d B，sequence=%d，channel=%s，themes=%d，packages=%d）"
          % (out_path, len(raw), sequence, channel, len(catalog["themes"]), len(catalog["packages"])))
    return 0


# --------------------------------------------------------------------------
# dry-run：模拟客户端
# --------------------------------------------------------------------------

def cmd_dry_run(args):
    release_dir = Path(args.get("--release-dir", "")).resolve()
    trust_path = args.get("--trust")
    catalog_name = args.get("--catalog", "stable.json")
    if not release_dir.is_dir() or not trust_path:
        print("theme_pkg dry-run: 需要 --release-dir <dir> --trust <theme-trust.cjs>", file=sys.stderr)
        return 2
    catalog_path = release_dir / catalog_name
    if not catalog_path.is_file():
        print("theme_pkg dry-run: 清单缺失: %s" % catalog_path, file=sys.stderr)
        return 2
    try:
        trust = load_trust(trust_path)
        now_dt = _parse_now(args.get("--now"))
    except ThemePkgError as exc:
        print("theme_pkg dry-run: [%s] %s" % (exc.code, exc), file=sys.stderr)
        return 2
    state_dir = args.get("--state")
    if args.get("--live"):
        if not state_dir:
            print("theme_pkg dry-run: --live 需要 --state（把线上现役清单并入模拟接受状态）", file=sys.stderr)
            return 2
        try:
            live_raw, live_url = fetch_live_catalog(trust)
            live_cat = parse_catalog_strict(live_raw.decode("utf-8"))
        except (ThemePkgError, UnicodeDecodeError) as exc:
            code_live = exc.code if isinstance(exc, ThemePkgError) else "catalog_invalid"
            print("REJECT %s: 线上现役清单读不了（发布门 fail closed，不发布）：%s" % (code_live, exc))
            return 1
        atomic_write_bytes(Path(state_dir) / "catalog" / ("%d.json" % live_cat["sequence"]), live_raw)
        print("live OK：线上现役清单序号 %d（%s）已并入模拟接受状态；新清单序号必须更高，同序号必须同字节"
              % (live_cat["sequence"], live_url))
    catalog_bytes = catalog_path.read_bytes()
    code, lines = verify_catalog(catalog_bytes, trust, now_dt, state_dir=state_dir,
                                 write_state=True, label="dry-run")
    for line in lines:
        print(line)
    if code != 0:
        return code
    catalog = parse_catalog_strict(catalog_bytes.decode("utf-8"))
    objects_dir = release_dir / "objects"
    # 逐对象核对：存在、字节数、compressedSha256、限长解压、rawBytes、rawSha256
    for p in catalog["packages"]:
        asset = objects_dir / p["assetName"]
        if not asset.is_file():
            print("REJECT integrity_failed: 对象缺失 objects/%s" % p["assetName"])
            return 1
        blob = asset.read_bytes()
        if len(blob) != p["compressedBytes"]:
            print("REJECT integrity_failed: %s 字节数 %d != compressedBytes %d"
                  % (p["assetName"], len(blob), p["compressedBytes"]))
            return 1
        if sha256_hex(blob) != p["compressedSha256"]:
            print("REJECT integrity_failed: %s compressedSha256 不符" % p["assetName"])
            return 1
        try:
            raw = decompress_bytes(blob, p["compression"], max_output=p["rawBytes"])
        except ThemePkgError as exc:
            print("REJECT %s: %s: %s" % (exc.code, p["assetName"], exc))
            return 1
        if len(raw) != p["rawBytes"]:
            print("REJECT integrity_failed: %s 解压后 %d B != rawBytes %d" % (p["assetName"], len(raw), p["rawBytes"]))
            return 1
        if sha256_hex(raw) != p["rawSha256"]:
            print("REJECT integrity_failed: %s 解压后 rawSha256 不符" % p["assetName"])
            return 1
        print("object OK %s（%d B -> %d B）" % (p["assetName"], len(blob), len(raw)))
    # 依赖闭包复核
    by_idver = {_idver(p["id"], p["version"]): p for p in catalog["packages"]}
    for t in catalog["themes"]:
        closed = _closure(t["entry"], by_idver)
        if set(t["packages"]) != closed:
            print("REJECT catalog_invalid: %s packages 与闭包不相等" % t["id"])
            return 1
        print("closure OK %s（%s）" % (t["id"], " -> ".join(t["packages"])))
    # gh 发布命令清单（只打印，不执行）：先不可变对象、逐源回读，再发布清单（RELEASE §7）
    assets = sorted(p["assetName"] for p in catalog["packages"])
    print("")
    print("# 发布命令清单（仅打印，不执行；先对象后目录，逐源回读校验后再发布 stable.json）：")
    print("gh release create themes-objects --title \"raxbox theme objects (rolling)\" \\")
    print("  --notes \"content-addressed theme objects; asset = <rawSha256>.<br|gz>\" \\")
    for name in assets:
        print("  %s \\" % (objects_dir / name))
    print("gh release upload themes-objects %s --clobber" % " ".join(str(objects_dir / n) for n in assets))
    print("gh release create themes-catalog --title \"raxbox themes catalog (rolling)\" \\")
    print("  --notes \"themes catalog (channel=%s)\" \\" % catalog["channel"])
    print("  %s" % catalog_path)
    print("gh release upload themes-catalog %s --clobber" % catalog_path)
    print("# 标签 themes-catalog / themes-objects 为滚动发布，不匹配插件更新器的 vX.Y.Z 模式，不会被误选。")
    if not args.get("--live"):
        print("# 提醒：本次未对照线上现役清单（--live）。stable.json 是同名覆盖：新序号一旦不高于客户端已接受的"
              "最高序号，整份清单按回放拒收（2026-12-25 事故）。")
    print("dry-run OK：清单、全部对象与依赖闭包核对通过（未执行任何发布命令）。")
    return 0


# --------------------------------------------------------------------------
# resident（§14 四桶）
# --------------------------------------------------------------------------

def _overlay_builder():
    path = Path(__file__).resolve().with_name("build_overlay.py")
    if not path.is_file():
        return None
    code = compile(path.read_bytes(), str(path), "exec")
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location("build_overlay_theme_pkg", path))
    exec(code, module.__dict__)
    return module


def _css_block_bytes(path):
    try:
        text = Path(path).read_text(encoding="utf-8")
    except OSError:
        return 0, False
    begin = text.find(THEME_CSS_BEGIN)
    if begin < 0:
        return 0, False
    end = text.find(THEME_CSS_END, begin + len(THEME_CSS_BEGIN))
    if end < 0:
        return 0, False
    return len(text[begin + len(THEME_CSS_BEGIN):end].encode("utf-8")), True


def cmd_resident(args):
    root = Path(args.get("--root", ".")).resolve()
    out_path = args.get("--out")
    if not out_path:
        print("theme_pkg resident: 需要 --root 与 --out", file=sys.stderr)
        return 2
    overlay_dir = root / "src" / "overlay"
    notes = []
    overlay_bucket = 0
    thumbnail_bucket = 0
    shards = []
    if overlay_dir.is_dir():
        shards = sorted(p for p in overlay_dir.glob("05-theme-*.js") if p.is_file())
        for shard in shards:
            text = shard.read_text(encoding="utf-8")
            size = len(decomment_js(text).encode("utf-8"))
            if shard.name == "05-theme-thumbnail.js":
                thumbnail_bucket = size       # 缩略图计 ui 桶（跨模块只计一次）
            else:
                overlay_bucket += size
    else:
        notes.append("overlay: SKIP（不存在 src/overlay/）")
    cross_delta = None
    cross_expected = None
    cross_error = None
    builder = _overlay_builder()
    if builder is not None and overlay_dir.is_dir() and shards:
        try:
            full, _ = builder.assemble_bytes(overlay_dir)
            excluded, _ = builder.assemble_bytes(overlay_dir, exclude_prefixes=("05-theme",))
            cross_delta = len(full) - len(excluded)
            cross_expected = overlay_bucket + thumbnail_bucket
            cross_error = cross_delta - cross_expected
        except (OSError, ValueError, FileNotFoundError) as exc:
            notes.append("overlay: 交叉验证跳过（%s）" % exc)
    else:
        notes.append("overlay: 交叉验证跳过（缺 build_overlay.py 或无 05-theme 分片）")

    store_bucket = 0
    for name in STORE_BUCKET_FILES:
        path = root / name
        if path.is_file():
            store_bucket += path.stat().st_size
        else:
            notes.append("store: 缺 %s（按 0 计，集成后复核）" % name)
    assets_bucket = 0
    for name in ASSETS_BUCKET_FILES:
        path = root / name
        if path.is_file():
            assets_bucket += path.stat().st_size
        else:
            notes.append("assets: 缺 %s（按 0 计，集成后复核）" % name)

    ui_bucket = thumbnail_bucket
    css_bytes, css_found = _css_block_bytes(root / "src" / "overlay" / "06-instance-dom-and-styles.js")
    if css_found:
        ui_bucket += css_bytes
    else:
        notes.append("ui: 未找到 %s … %s 标记（按 0 计，集成后复核）" % (THEME_CSS_BEGIN, THEME_CSS_END))
    # 跨分片接线：非主题分片里带 zu-theme-wire 标记的行（去注释后字节），计入 ui 桶的「接线」。
    wiring_lines, wiring_files = 0, []
    if overlay_dir.is_dir():
        for shard in sorted(overlay_dir.glob("*.js")):
            if shard.name.startswith("05-theme-"):
                continue
            count = sum(len(decomment_js(line).encode("utf-8")) for line in shard.read_text(encoding="utf-8").split("\n")
                        if WIRING_MARK in line)
            if count:
                wiring_lines += count
                wiring_files.append("%s=%d" % (shard.name, count))
    ui_bucket += wiring_lines
    notes.append("wiring: 接线行 %d B（%s）" % (wiring_lines, ", ".join(wiring_files) or "无标记行"))
    # 主进程接线不在四桶口径内，按「新增跨模块代码计入且只计一次」留痕：记主题相关行（去注释）的现值，
    # 与基线的净变化写在证据里（净减时不另计）。
    for rel in MAIN_WIRING_FILES:
        path = root / rel
        if path.is_file():
            size = sum(len(decomment_js(line).encode("utf-8")) for line in path.read_text(encoding="utf-8").split("\n")
                       if "heme" in line)
            notes.append("main-wiring: %s 主题相关行 %d B（去注释，不进四桶）" % (rel, size))

    doc = {"overlay": overlay_bucket, "store": store_bucket, "assets": assets_bucket, "ui": ui_bucket}
    total = sum(doc.values())
    atomic_write_text(out_path, json.dumps(doc, sort_keys=True, separators=(",", ":")) + "\n")
    print("resident: overlay=%d store=%d assets=%d ui=%d total=%d（预算 %d B，%s）"
          % (overlay_bucket, store_bucket, assets_bucket, ui_bucket, total, RESIDENT_BUDGET,
             "超 %d B" % (total - RESIDENT_BUDGET) if total > RESIDENT_BUDGET else "余量 %d B" % (RESIDENT_BUDGET - total)))
    if cross_delta is not None:
        print("resident: overlay cross-check delta=%d expected=%d error=%d"
              % (cross_delta, cross_expected, cross_error))
    for note in notes:
        print("resident note: %s" % note)
    log_lines = ["resident log（生成于 theme_pkg.py resident）", json.dumps(doc, sort_keys=True), ""]
    if cross_delta is not None:
        log_lines.append("cross-check: full-excluded delta=%d, per-shard sum+thumbnail=%d, error=%d"
                         % (cross_delta, cross_expected, cross_error))
    log_lines.extend("note: " + note for note in notes)
    atomic_write_text(str(out_path) + ".log", "\n".join(log_lines) + "\n")
    return 0


# --------------------------------------------------------------------------
# check ＋ release-inputs
# --------------------------------------------------------------------------

def _iter_tree_files(root, rel):
    base = Path(root) / rel
    if not base.is_dir():
        return []
    return sorted(p for p in base.rglob("*") if p.is_file())


def run_check(root, build_dir=None, out=None):
    """check 四节＋overlay 映射；返回失败数。out 为打印函数。"""
    root = Path(root).resolve()
    build_dir = Path(build_dir or (root / "dist" / "theme")).resolve()
    say = out or print
    failures = 0
    node = node_executable()

    # 1. vendor 摘要
    if not VENDOR.is_dir() and not (Path(root) / "src/theme-engine/vendor/pixi.js/8.23.0").is_dir():
        say("vendor: SKIP（本树无 vendor；pixi 由工具 checkout 回退提供）")
    else:
        try:
            sums = verify_vendor()
            say("vendor: OK（SHA256SUMS %d 项全部相符）" % len(sums))
        except (OSError, ValueError) as exc:
            say("vendor: FAIL（%s）" % exc)
            failures += 1

    # 2. build 两次同字节（可复现）
    if node is None:
        say("deterministic: SKIP（node 缺失，无法压缩/校验）")
    else:
        try:
            a = build_all(root, quiet=True)
            b = build_all(root, quiet=True)
            ma = build_map_bytes(a[0], a[1], a[2], "br")
            mb = build_map_bytes(b[0], b[1], b[2], "br")
            bytes_a = [p["assetName"] + ":" + p["compressedSha256"] for p in a[0]]
            bytes_b = [p["assetName"] + ":" + p["compressedSha256"] for p in b[0]]
            if ma == mb and bytes_a == bytes_b:
                say("deterministic: OK（两次构建 build-map 与对象摘要逐字节相同，%d 包）" % len(a[0]))
            else:
                say("deterministic: FAIL（两次构建不一致）")
                failures += 1
        except ThemePkgError as exc:
            say("deterministic: FAIL（[%s] %s）" % (exc.code, exc))
            failures += 1

    # 3. build-map 与源码序列一致
    bmap_path = build_dir / "build-map.json"
    if not bmap_path.is_file():
        say("build-map: SKIP（不存在 %s；先运行 build）" % bmap_path)
    elif node is None:
        say("build-map: SKIP（node 缺失）")
    else:
        try:
            current = bmap_path.read_bytes()
            packages, themes, skipped = build_all(root, quiet=True)
            expected = build_map_bytes(packages, themes, skipped, json.loads(current).get("compression", "br"))
            if current == expected:
                say("build-map: OK（与源码序列一致）")
            else:
                say("build-map: FAIL（与重新构建不一致；源码或压缩设置已变，请重新 build）")
                failures += 1
        except (OSError, ValueError, ThemePkgError) as exc:
            say("build-map: FAIL（%s）" % exc)
            failures += 1

    # 4. 主包排除
    engine_leftovers = []
    for rel in ("theme-engine.js", Path(PLUGIN_DIR) / "theme-engine.js"):
        if (root / rel).is_file():
            engine_leftovers.append(str(rel))
    marker_hits = []
    for name in RUNTIME_MARKER_FILES:
        path = root / name
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        for marker in CHECK_MARKERS:
            if marker in text:
                marker_hits.append("%s 含 %r" % (name, marker))
    if engine_leftovers or marker_hits:
        say("main-package: FAIL（%s）" % "；".join(engine_leftovers + marker_hits))
        failures += 1
    else:
        scanned = [n for n in RUNTIME_MARKER_FILES if (root / n).is_file()]
        say("main-package: OK（无 theme-engine.js；无引擎标记子串；扫描 %d 个运行文件%s）"
            % (len(scanned), "；缺 theme-trust.cjs" if not (root / "theme-trust.cjs").is_file() else ""))

    # 5. overlay 映射：src/theme-engine/** 与 src/theme-pack/** 不得进 overlay 分片集合
    overlay_dir = root / "src" / "overlay"
    engine_files = _iter_tree_files(root, "src/theme-engine") + _iter_tree_files(root, "src/theme-pack")
    if not overlay_dir.is_dir() or not engine_files:
        say("overlay-map: SKIP（缺 src/overlay 或 src/theme-engine|src/theme-pack）")
    else:
        builder = _overlay_builder()
        if builder is None:
            say("overlay-map: SKIP（缺 build_overlay.py）")
        else:
            shard_names = set(p.name for p in builder.list_parts(overlay_dir))
            engine_names = set(p.name for p in engine_files)
            engine_hashes = set(sha256_hex(p.read_bytes()) for p in engine_files)
            shard_hashes = set()
            overlaps = shard_names & engine_names
            if not overlaps:
                for shard in builder.list_parts(overlay_dir):
                    shard_hashes.add(sha256_hex(shard.read_bytes()))
                overlaps = {"%s（字节与引擎/主题包源相同）" % p.name
                            for p in builder.list_parts(overlay_dir) if sha256_hex(p.read_bytes()) in engine_hashes}
            if overlaps:
                say("overlay-map: FAIL（overlay 分片与 src/theme-engine|src/theme-pack 重叠: %s）"
                    % ", ".join(sorted(overlaps)))
                failures += 1
            else:
                say("overlay-map: OK（%d 个 overlay 分片与引擎/主题包源无名字或字节重叠）" % len(shard_names))
    return failures


def cmd_check(args):
    root = args.get("--root")
    if not root:
        print("theme_pkg check: 需要 --root", file=sys.stderr)
        return 2
    failures = run_check(Path(root).resolve(), args.get("--build-dir"))
    return 1 if failures else 0


def _check_url_source(url, field, reasons, what):
    if not isinstance(url, str) or not url:
        reasons.append("%s: %s 缺失" % (what, field))
        return
    m = re.match(r"^https://([^/?#]+)([/?#].*)?$", url)
    if not m:
        reasons.append("%s: %s 不是 https URL: %s" % (what, field, url))
        return
    host = m.group(1).lower()
    host_only = host.split(":")[0]
    if ("<" in host or ">" in host or "your_" in host or host_only.endswith(".invalid")):
        reasons.append("%s: %s 主机名是占位词（placeholder host）: %s" % (what, field, host))


def _trust_strictness(trust, where, reasons):
    if trust.get("placeholder") is True:
        reasons.append("%s: 占位态信任根（placeholder: true）——发布前必须配置真实发布源" % where)
    if trust.get("test") is True:
        reasons.append("%s: 测试信任根（test: true）不得进入生产发布" % where)
    sources = trust.get("sources")
    if not isinstance(sources, list) or not sources:
        reasons.append("%s: sources 缺失" % where)
        return
    for source in sources:
        if not isinstance(source, dict):
            reasons.append("%s: sources[i] 不是对象" % where)
            continue
        _check_url_source(source.get("catalog"), "catalog", reasons, where)
        _check_url_source(source.get("objects"), "objects", reasons, where)


def cmd_release_inputs(args):
    root_arg = args.get("--root")
    if not root_arg:
        print("theme_pkg release-inputs: 需要 --root", file=sys.stderr)
        return 2
    root = Path(root_arg).resolve()
    reasons = []

    # 第一部分：check 全部四节（失败原因逐条并计）
    sink = []

    def capture(line):
        sink.append(line)

    failures = run_check(root, root / "dist" / "theme", out=capture)
    if failures:
        reasons.extend(line for line in sink if ": FAIL" in line)

    # 第二部分：信任根严格性（根目录与 plugins 副本各一份、内容一致）
    trust_paths = [root / "theme-trust.cjs", root / PLUGIN_DIR / "theme-trust.cjs"]
    docs = []
    for path in trust_paths:
        if not path.is_file():
            reasons.append("信任根: 缺 %s" % path.relative_to(root))
            continue
        try:
            docs.append((path, load_trust(path)))
        except ThemePkgError as exc:
            reasons.append("信任根: %s 无法解析（%s）" % (path.relative_to(root), exc))
    if len(docs) == len(trust_paths) and len(docs) == 2:
        if json.dumps(docs[0][1], sort_keys=True) != json.dumps(docs[1][1], sort_keys=True):
            reasons.append("信任根: 根目录与 %s 两份 theme-trust.cjs 内容不一致" % PLUGIN_DIR)
        else:
            before = len(reasons)
            _trust_strictness(docs[0][1], "信任根", reasons)
            del reasons[before:0]     # 顺序无涉，仅防重复展开

    # 第三部分：两份 plugin.json 的 packageLayout.files 不得含引擎/雪标记
    for rel in (Path(PLUGIN_DIR) / ".zcode-plugin/plugin.json", Path(PLUGIN_DIR) / ".claude-plugin/plugin.json"):
        path = root / rel
        if not path.is_file():
            continue
        try:
            files = json.loads(path.read_text(encoding="utf-8")).get("packageLayout", {}).get("files", [])
        except (OSError, ValueError) as exc:
            reasons.append("packageLayout: %s 无法解析（%s）" % (rel, exc))
            continue
        for listed in files:
            listed_path = root / listed
            if not listed_path.is_file():
                reasons.append("packageLayout: %s 列出但缺失: %s" % (rel, listed))
                continue
            if str(listed).endswith("theme-engine.js"):
                reasons.append("packageLayout: %s 仍列出 theme-engine.js: %s" % (rel, listed))
            try:
                content = listed_path.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                continue
            for marker in LAYOUT_MARKERS:
                if marker in content:
                    reasons.append("packageLayout: %s 内含主包禁带标记 %r（%s）" % (listed, marker, rel))
    # 根目录 theme-engine.js（主包正本不得存在）
    if (root / "theme-engine.js").is_file():
        # run_check 的 main-package 已报；这里不重复

        pass
    if reasons:
        print("release-inputs: 不通过（%d 项）：" % len(reasons))
        for reason in reasons:
            print("  - %s" % reason)
        return 1
    print("release-inputs: 通过（check 四节＋信任根严格性＋packageLayout 扫描全部通过）。")
    return 0


# --------------------------------------------------------------------------
# dev-trust
# --------------------------------------------------------------------------

def cmd_dev_trust(args):
    out = args.get("--out")
    catalog_url = args.get("--catalog-url")
    objects_url = args.get("--objects-url")
    if not (out and catalog_url and objects_url):
        print("theme_pkg dev-trust: 需要 --out <仓库外路径> --catalog-url <url> --objects-url <url>", file=sys.stderr)
        return 2
    out_path = Path(out).expanduser()
    if is_inside_checkout(out_path):
        print("theme_pkg dev-trust: 拒绝写入仓库内路径（--out 解析后必须落在仓库外）: %s" % out_path, file=sys.stderr)
        return 2
    reasons = []
    _check_url_source(catalog_url, "catalog-url", reasons, "dev-trust")
    _check_url_source(objects_url, "objects-url", reasons, "dev-trust")
    if reasons:
        for reason in reasons:
            print("theme_pkg dev-trust: %s" % reason, file=sys.stderr)
        return 2
    doc = {
        "schema": 1, "channel": "stable",
        "sources": [{"id": "dev", "redirectHosts": [], "catalog": catalog_url, "objects": objects_url}],
        "test": True,
    }
    text = ("// Generated by scripts/theme_pkg.py dev-trust — TEST trust root (test: true).\n"
            "// 仅用于开发与隔离实例，绝不进仓库、绝不随生产包分发。\n"
            "module.exports = " + json.dumps(doc, sort_keys=True) + ";\n")
    atomic_write_text(out_path, text)
    print("dev-trust: %s（test: true, sources=dev）" % out_path)
    return 0


# --------------------------------------------------------------------------
# rebuild-pixi-iife（自 build_theme_engine.py 原样迁移）
# --------------------------------------------------------------------------

def _pinned_sums():
    if not PIXI_SUMS.is_file():
        raise FileNotFoundError("vendor 校验清单缺失: %s" % PIXI_SUMS)
    sums = {}
    for line in PIXI_SUMS.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) != 2 or len(parts[0]) != 64:
            raise ValueError("SHA256SUMS 行格式非法: %s" % line)
        sums[parts[1]] = parts[0].lower()
    return sums


def verify_vendor():
    """校验 vendored Pixi 输入完整性（--check／构建共同调用；缺失或被篡改即显式失败）。"""
    if not PIXI_SUMS.is_file():
        raise FileNotFoundError("vendor 校验清单缺失: %s" % PIXI_SUMS)
    if not PIXI_LICENSE.is_file():
        raise FileNotFoundError("vendored Pixi LICENSE 缺失: %s（pixi 包头部需逐字内嵌）" % PIXI_LICENSE)
    missing = [str(p) for p in (PIXI_MJS, PIXI_IIFE) if not p.is_file()]
    if missing:
        raise FileNotFoundError(
            "vendored PixiJS 产物缺失: " + ", ".join(missing)
            + "。请在授权环境执行 `python3 -B scripts/theme_pkg.py rebuild-pixi-iife` 或从带该文件的检出同步")
    sums = _pinned_sums()
    for name, path in (("pixi.min.mjs", PIXI_MJS), ("rax-pixi.iife.js", PIXI_IIFE)):
        want = sums.get(name)
        if not want:
            raise ValueError("SHA256SUMS 缺少 %s 的钉值" % name)
        got = sha256_hex(path.read_bytes())
        if got != want:
            raise ValueError("vendored PixiJS 校验失败: %s SHA-256 不匹配（want %s, got %s）；拒绝构建" % (name, want, got))
    return sums


def rebuild_pixi_iife():
    """显式 vendor 重建（授权环境）：esbuild 0.28.2 打包到临时文件，SHA-256 与钉值一致才原子落位。"""
    sums0 = _pinned_sums()
    in_want = sums0.get("pixi.min.mjs")
    if not in_want:
        raise ValueError("SHA256SUMS 缺少 pixi.min.mjs 的钉值")
    if not PIXI_MJS.is_file() or sha256_hex(PIXI_MJS.read_bytes()) != in_want:
        raise ValueError("输入 pixi.min.mjs 缺失或摘要与钉值不符；拒绝在未验证的输入上重建")
    npx = shutil.which("npx")
    if not npx:
        raise FileNotFoundError("本机无 npx，无法重建 rax-pixi.iife.js；请从带该文件的检出同步")
    want = sums0.get("rax-pixi.iife.js")
    if not want:
        raise ValueError("SHA256SUMS 缺少 rax-pixi.iife.js 的钉值")
    fd_in, entry_name = tempfile.mkstemp(dir=VENDOR, prefix=".entry.", suffix=".mjs")
    os.close(fd_in)
    entry = Path(entry_name)
    fd_out, out_name = tempfile.mkstemp(dir=VENDOR, prefix=".rax-pixi.iife.", suffix=".tmp")
    os.close(fd_out)
    tmp_path = Path(out_name)
    mine = (entry, tmp_path)
    try:
        entry.write_text('export * from "./pixi.min.mjs";\n', encoding="utf-8")
        subprocess.run([npx, "-y", "esbuild@0.28.2", str(entry), "--bundle", "--format=iife",
                        "--global-name=RaxPixi", "--minify", "--legal-comments=none",
                        f"--outfile={tmp_path}"], check=True,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        got = sha256_hex(tmp_path.read_bytes())
        if got != want:
            raise ValueError(
                "重建产物 SHA-256 与钉值不一致（want %s, got %s）；未覆盖现有 rax-pixi.iife.js。"
                "esbuild 版本/输入变化时须人工复核后重钉 SHA256SUMS" % (want, got))
        tmp_path.replace(PIXI_IIFE)
        print("rax-pixi.iife.js 重建完成并校验通过（%s…）" % got[:16])
    finally:
        for item in mine:
            item.unlink(missing_ok=True)


def cmd_rebuild_pixi_iife(args):
    try:
        rebuild_pixi_iife()
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print("theme_pkg rebuild-pixi-iife: %s" % exc, file=sys.stderr)
        return 1
    return 0


# --------------------------------------------------------------------------
# 参数解析与 main
# --------------------------------------------------------------------------

_COMMAND_SPEC = {
    "build": {"--root": 1, "--out": 1, "--compression": 1, "--version": "*", "--no-backfill": 0},
    "catalog": {"--root": 1, "--build-dir": 1, "--sequence": 1, "--channel": 1, "--out": 1,
                "--now": 1, "--include-fixtures": 0},
    "dry-run": {"--release-dir": 1, "--trust": 1, "--now": 1, "--state": 1, "--catalog": 1, "--live": 0},
    "resident": {"--root": 1, "--out": 1},
    "release-inputs": {"--root": 1},
    "dev-trust": {"--out": 1, "--catalog-url": 1, "--objects-url": 1},
    "rebuild-pixi-iife": {},
    "check": {"--root": 1, "--build-dir": 1},
}


def parse_args(argv):
    if not argv:
        return None, None, "缺少子命令（build|catalog|dry-run|resident|release-inputs|dev-trust|rebuild-pixi-iife|check）"
    command = argv[0]
    if command not in _COMMAND_SPEC:
        return None, None, "未知子命令: %s" % command
    spec = _COMMAND_SPEC[command]
    args = {}
    rest = list(argv[1:])
    # --node 对所有子命令通用：压缩/校验/兜底解析用的 node（PATH 上没有 node 的机器）。缺省 PATH 上的 node，其次
    # 环境变量 ZUSAGE_TEST_NODE；进程内调用方（sync_plugin 的构建器入口、发版链）没有这个参数可传，走同一条默认解析
    if "--node" in rest:
        at = rest.index("--node")
        if at + 1 >= len(rest):
            return None, None, "%s：--node 缺少值" % command
        args["--node"] = rest[at + 1]
        del rest[at:at + 2]
    i = 0
    while i < len(rest):
        token = rest[i]
        if token not in spec:
            return None, None, "%s：未知参数 %s" % (command, token)
        takes = spec[token]
        if takes == 0:
            args[token] = True
            i += 1
            continue
        if i + 1 >= len(rest):
            return None, None, "%s：%s 缺少值" % (command, token)
        value = rest[i + 1]
        if takes == "*":
            args.setdefault(token, []).append(value)
        else:
            args[token] = value
        i += 2
    return command, args, None


def main(argv=None, root=None):
    """root 不为空时是 sync_plugin.py 的构建器入口（与其他 build_*.py 同签名）：无论是否带
    --check 都只做一致性校验，不产出主包文件（规格 §13.2）。"""
    argv = list(sys.argv[1:] if argv is None else argv)
    if root is not None:
        set_node(None)   # 构建器入口没有 --node 可传：按默认解析，不继承同进程此前 CLI 调用留下的显式指定
        return cmd_check({"--root": str(root), "--build-dir": None})
    command, args, error = parse_args(argv)
    if error:
        print("theme_pkg: %s" % error, file=sys.stderr)
        return 2
    set_node(args.get("--node"))
    handlers = {
        "build": cmd_build, "catalog": cmd_catalog, "dry-run": cmd_dry_run, "resident": cmd_resident,
        "release-inputs": cmd_release_inputs, "dev-trust": cmd_dev_trust,
        "rebuild-pixi-iife": cmd_rebuild_pixi_iife, "check": cmd_check,
    }
    return handlers[command](args)


if __name__ == "__main__":
    sys.exit(main())
