#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Theme FX Runtime 构建器：把 src/theme-engine/ 分层源码与 vendored PixiJS 8.23.0 IIFE
拼成单文件 plugins/zcode-token-usage-statusbar/theme-engine.js。

零 npm 运行时依赖、零网络：PixiJS 以 pinned tarball 的 dist/pixi.min.mjs 原文 vendored 在
src/theme-engine/vendor/pixi.js/8.23.0/，预打好的 rax-pixi.iife.js（esbuild 0.28.2,
--format=iife --global-name=RaxPixi）与之同目录并带 SHA 校验。本脚本永不隐式联网：
默认构建与 --check 只消费已 vendored 的 IIFE，缺失或被篡改即显式失败；
重建 IIFE 属于显式 vendor 更新流程，须在授权环境执行 `--rebuild-pixi-iife`
（构建到临时文件，SHA-256 与 SHA256SUMS 钉值一致才原子落位）。

产物头部内嵌第三方许可（MIT 要求许可文本随实质性副本分发）：
  - PixiJS v8.23.0：逐字内嵌 vendored LICENSE（单一事实来源，vendor 缺失即失败）；
  - SnowTale：移植自 zeyu-snowtale/SnowTale@55524eb 的场景/物理算法，内嵌其 MIT 与提交钉。
  详见 THIRD_PARTY_NOTICES.md（源码仓库随行，不进分发包）。

拼接顺序（固定层序，层内按文件名字典序，与 build_market.py 同款纪律）：
  runtime → motion → physics → integration → renderers → scenes/** → shaders → index.js

用法：
  python3 scripts/build_theme_engine.py          # 生成插件目录产物
  python3 scripts/build_theme_engine.py --check  # 逐字节校验，不写文件
  python3 scripts/build_theme_engine.py --rebuild-pixi-iife  # 授权环境重建 IIFE（显式联网）
"""
import hashlib
import importlib.util
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src" / "theme-engine"
VENDOR = SRC / "vendor" / "pixi.js" / "8.23.0"
PIXI_IIFE = VENDOR / "rax-pixi.iife.js"
PIXI_MJS = VENDOR / "pixi.min.mjs"
PIXI_LICENSE = VENDOR / "LICENSE"
PIXI_SUMS = VENDOR / "SHA256SUMS"
TARGET = ROOT / "theme-engine.js"   # 根正本；sync_plugin.py 同步到插件副本与运行目录（与 overlay.js 同款）
LAYER_ORDER = ["runtime", "motion", "physics", "integration", "renderers", "scenes", "shaders"]
PART_RE = re.compile(r"^[0-9]{2}-[A-Za-z0-9_-]+\.js$|^[A-Za-z0-9_-]+\.js$")

# SnowTale 移植许可（zeyu-snowtale/SnowTale @ 55524ebb，MIT）；与 THIRD_PARTY_NOTICES.md 保持一致。
SNOWTALE_LICENSE = (
    "MIT License\n"
    "\n"
    "Copyright (c) 2026 Shi Yike\n"
    "Copyright (c) 2026 SnowTale Contributors\n"
    "\n"
    "Permission is hereby granted, free of charge, to any person obtaining a copy\n"
    "of this software and associated documentation files (the \"Software\"), to deal\n"
    "in the Software without restriction, including without limitation the rights\n"
    "to use, copy, modify, merge, publish, distribute, sublicense, and/or sell\n"
    "copies of the Software, and to permit persons to whom the Software is\n"
    "furnished to do so, subject to the following conditions:\n"
    "\n"
    "The above copyright notice and this permission notice shall be included in\n"
    "all copies or substantial portions of the Software.\n"
    "\n"
    "THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\n"
    "IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\n"
    "FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\n"
    "AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\n"
    "LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\n"
    "OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN\n"
    "THE SOFTWARE.\n"
)


def _iter_layer_parts(layer_dir: Path):
    if not layer_dir.is_dir():
        return []
    strays = sorted(p.name for p in layer_dir.glob("*.js") if p.is_file() and not PART_RE.match(p.name))
    if strays:
        raise ValueError(f"{layer_dir} 下存在不匹配命名 NN-*.js / *.js 的文件: {', '.join(strays)}")
    parts = sorted(p for p in layer_dir.iterdir() if p.is_file() and PART_RE.match(p.name))
    # scenes/ 允许一层子目录（snowtale/）
    for sub in sorted(p for p in layer_dir.iterdir() if p.is_dir()):
        parts.extend(sorted(p for p in sub.glob("*.js") if p.is_file()))
    return parts


def _pinned_sums():
    """解析 SHA256SUMS（跳过 # 注释行），返回 {文件名: sha256}。"""
    sums = {}
    for line in PIXI_SUMS.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) != 2 or len(parts[0]) != 64:
            raise ValueError(f"SHA256SUMS 行格式非法: {line}")
        sums[parts[1]] = parts[0].lower()
    return sums


def verify_vendor():
    """校验 vendored Pixi 输入完整性：两个产物都存在且 SHA-256 与钉值一致。

    被 --check 与正式构建共同调用（防篡改，T010）；任何缺失/不匹配都以显式异常失败，
    绝不写文件、绝不联网。"""
    if not PIXI_SUMS.is_file():
        raise FileNotFoundError(f"vendor 校验清单缺失: {PIXI_SUMS}")
    if not PIXI_LICENSE.is_file():
        raise FileNotFoundError(f"vendored Pixi LICENSE 缺失: {PIXI_LICENSE}（产物头部需逐字内嵌）")
    missing = [str(p) for p in (PIXI_MJS, PIXI_IIFE) if not p.is_file()]
    if missing:
        raise FileNotFoundError(
            "vendored PixiJS 产物缺失: " + ", ".join(missing)
            + "。默认构建/校验不联网重建；请在授权环境执行"
            " `python3 scripts/build_theme_engine.py --rebuild-pixi-iife` 或从带该文件的检出同步"
            "（见 src/theme-engine/vendor/pixi.js/8.23.0/README.md）"
        )
    sums = _pinned_sums()
    for name, path in (("pixi.min.mjs", PIXI_MJS), ("rax-pixi.iife.js", PIXI_IIFE)):
        want = sums.get(name)
        if not want:
            raise ValueError(f"SHA256SUMS 缺少 {name} 的钉值")
        got = hashlib.sha256(path.read_bytes()).hexdigest()
        if got != want:
            raise ValueError(f"vendored PixiJS 校验失败: {name} SHA-256 不匹配（want {want}, got {got}）；拒绝构建")
    return sums


def _rebuild_pixi_iife():
    """显式 vendor 重建（授权环境）：npx esbuild 打包到临时文件，SHA-256 与钉值一致才原子落位。

    复审 F1：入口与输出都用唯一临时名（mkstemp，fd 立即关闭），绝不触碰预存在的
    `_entry.mjs` 等同名文件；写入前先验输入摘要（verify_vendor）；失败只清理自己
    创建的文件，保留旧 IIFE；输出与钉值不一致时不覆盖、不更新 SHA256SUMS——重钉
    属于人工决策。并发两次重建互不清理对方的临时文件（名字唯一）。"""
    sums0 = _pinned_sums()   # 输入摘要先验（pixi.min.mjs 与钉值一致；当前 IIFE 本来就是待替换的旧字节，不在校验范围）
    in_want = sums0.get("pixi.min.mjs")
    if not in_want:
        raise ValueError("SHA256SUMS 缺少 pixi.min.mjs 的钉值")
    if not PIXI_MJS.is_file() or hashlib.sha256(PIXI_MJS.read_bytes()).hexdigest() != in_want:
        raise ValueError("输入 pixi.min.mjs 缺失或摘要与钉值不符；拒绝在未验证的输入上重建")
    npx = shutil.which("npx")
    if not npx:
        raise FileNotFoundError("本机无 npx，无法重建 rax-pixi.iife.js；请从带该文件的检出同步")
    want = sums0.get("rax-pixi.iife.js")
    if not want:
        raise ValueError("SHA256SUMS 缺少 rax-pixi.iife.js 的钉值")
    fd_in, entry_name = tempfile.mkstemp(dir=VENDOR, prefix=".entry.", suffix=".mjs")
    os.close(fd_in)   # 入口内容由 write_text 写入；mkstemp 的描述符必须立即关闭（F1 零泄漏）
    entry = Path(entry_name)
    fd_out, out_name = tempfile.mkstemp(dir=VENDOR, prefix=".rax-pixi.iife.", suffix=".tmp")
    os.close(fd_out)
    tmp_path = Path(out_name)
    mine = (entry, tmp_path)
    try:
        entry.write_text('export * from "./pixi.min.mjs";\n', encoding="utf-8")
        subprocess.run([npx, "-y", "esbuild@0.28.2", str(entry), "--bundle", "--format=iife", "--global-name=RaxPixi",
                        "--minify", "--legal-comments=none", f"--outfile={tmp_path}"], check=True,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        got = hashlib.sha256(tmp_path.read_bytes()).hexdigest()
        if got != want:
            raise ValueError(
                f"重建产物 SHA-256 与钉值不一致（want {want}, got {got}）；"
                "未覆盖现有 rax-pixi.iife.js。esbuild 版本/输入变化时须人工复核后重钉 SHA256SUMS"
            )
        tmp_path.replace(PIXI_IIFE)
        print(f"rax-pixi.iife.js 重建完成并校验通过（{got[:16]}…）")
    finally:
        for item in mine:
            item.unlink(missing_ok=True)


def _license_header(pixi_license_text: str) -> str:
    """产物头部：生成声明 + 内嵌第三方 MIT 许可（随实质性副本分发的必需声明）。"""
    def _indent(block: str) -> str:
        return "\n".join(" * " + ln if ln else " *" for ln in block.splitlines())
    return (
        "/* RaxBox Theme FX Runtime - generated by scripts/build_theme_engine.py; do not edit.\n"
        " *\n"
        " * Third-party licenses (embedded here so they ship with every distributed copy;\n"
        " * full provenance in THIRD_PARTY_NOTICES.md of the source repository):\n"
        " *\n"
        " * This runtime bundles PixiJS v8.23.0 <https://github.com/pixijs/pixijs>, built from\n"
        " * the pinned npm tarball dist/pixi.min.mjs (see vendor SHA256SUMS). License:\n"
        + _indent(pixi_license_text.rstrip("\n")) + "\n"
        " *\n"
        " * The SnowTale winter theme (snow physics / scene algorithms in scenes/snowtale/)\n"
        " * is ported from zeyu-snowtale/SnowTale @ 55524ebb2b6dee7c82551109753477957b56e139.\n"
        " * License:\n"
        + _indent(SNOWTALE_LICENSE.rstrip("\n")) + "\n"
        " */\n"
    )


def _strip_js_comments(text):
    """按路径载入同目录共享模块 js_strip_comments.py（与 build_overlay.py 同款，用到时才载入）。
    2.1 A07-02：compile 已读字节执行，绕开 SourceFileLoader 的 __pycache__ 预置读通道
    （与 deploy_hot/_module_from_verified_source、release_tool 同一纪律）。"""
    path = Path(__file__).resolve().with_name("js_strip_comments.py")
    code = compile(path.read_bytes(), str(path), "exec")
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location("js_strip_comments_theme", path))
    exec(code, module.__dict__)
    return module.strip_js_comments(text)


def assemble_bytes(root: Path = ROOT):
    # 2.1 R3-05：src 树从 root 参数派生（此前无视参数、恒用模块自身 ROOT——release_tool 传
    # 被发布仓库的根也只会现建模块所在地树；现在传不存在根如实 FileNotFoundError）。
    src = Path(root).resolve() / "src" / "theme-engine"
    verify_vendor()
    # 2.1 A07-05：src/theme-engine 根层杂散 .js 防丢片门（与 build_overlay 的 strays 同款）——
    # 根层只认 index.js；新模块放错层目录（如直接放根）会静默不进引擎，本地 --check 绿而产物脱节。
    strays = sorted(p.name for p in src.glob("*.js") if p.is_file() and p.name != "index.js")
    if strays:
        raise ValueError(
            f"src/theme-engine/ 根层存在杂散 .js（不会参与拼接，为防静默丢片请移入 LAYER_ORDER 层目录）: {', '.join(strays)}"
        )
    pixi_license_text = PIXI_LICENSE.read_text(encoding="utf-8")
    header = _license_header(pixi_license_text).encode("utf-8") + (
        "(function () {\n'use strict';\n"
        "var RaxPixi = (function () {\n"
        "  /* esbuild --global-name=RaxPixi writes `var RaxPixi = (() => {...})();` at top level of this\n"
        "   * wrapper function, so the export object is captured as the wrapper's return value. */\n"
    ).encode("utf-8")
    chunks = [header,
              PIXI_IIFE.read_bytes(),
              b"\n  return typeof RaxPixi !== 'undefined' ? RaxPixi : {};\n"
        b"})();\n"
        b"window.RaxPixi = RaxPixi;   /* consumed by src/overlay/05-theme-engine-bridge.js */\n"]
    count = 0
    for layer in LAYER_ORDER:
        for part in _iter_layer_parts(src / layer):
            data = part.read_bytes()
            if not data:
                raise ValueError(f"theme-engine 模块源码为空: {part}")
            try:
                data.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise ValueError(f"分片非 UTF-8: {part.name}: {exc}") from None
            if b"\r\n" in data:
                raise ValueError(f"theme-engine 分片含 CRLF: {part.name}")
            # 自产模块与 overlay.js 同款去注释（scripts/js_strip_comments.py：只删注释、不动任何
            # 换行，行号与源文件逐行对应）；vendored Pixi IIFE 是第三方压缩产物，原样拼入。
            text = _strip_js_comments(data.decode("utf-8"))
            data = text.encode("utf-8")
            chunks.append(data if data.endswith(b"\n") else data + b"\n")
            count += 1
    entry = src / "index.js"
    if entry.is_file():
        data = entry.read_bytes()
        # 2.1 A07-04：入口文件与分片同门槛（UTF-8 可解码＋无 CRLF）——产物字节跨平台确定性纪律。
        try:
            data.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"src/theme-engine/index.js 非 UTF-8: {exc}") from None
        if b"\r\n" in data:
            raise ValueError("src/theme-engine/index.js 含 CRLF")
        chunks.append(data if data.endswith(b"\n") else data + b"\n")
        count += 1
    # 2.1 R05：构建版本戳（__build）——对戳前行节做 sha256 前 16 hex（同源确定性；引擎源变即变）。
    # 引擎热换后主进程在交付尾部派发 loaded 事件，渲染端比对 __zuEngineBuild/__build 决定受控重建
    # （05-theme-snow-pack.js / 05-theme-engine-bridge.js）。
    if count < 1:
        raise ValueError(f"src/theme-engine 下没有任何模块（LAYER_ORDER 层目录缺失或为空）: {src}")
    stamp = hashlib.sha256(b"".join(chunks)).hexdigest()[:16]
    chunks.append(b"window.RaxThemeEngine = { __build: \"" + stamp.encode("ascii") + b"\", createThemeFxRuntime: typeof raxCreateThemeFxRuntime === 'function' ? raxCreateThemeFxRuntime : null, createSnowTaleScene: typeof raxCreateThemeSnowScene === 'function' ? raxCreateThemeSnowScene : null, createShaderLayer: typeof raxCreateShaderLayer === 'function' ? raxCreateShaderLayer : null, createSurfaceRegistry: typeof raxCreateSurfaceRegistry === 'function' ? raxCreateSurfaceRegistry : null };\n})();\n")
    return b"".join(chunks), count


def main(argv=None, root: Path = ROOT):
    argv = sys.argv[1:] if argv is None else list(argv)
    unknown = [a for a in argv if a not in ("--check", "--rebuild-pixi-iife")]
    if unknown:
        print(f"build_theme_engine: 未知参数 {' '.join(unknown)}（仅支持 --check / --rebuild-pixi-iife）", file=sys.stderr)
        return 2
    if "--check" in argv and "--rebuild-pixi-iife" in argv:
        print("build_theme_engine: --check 与 --rebuild-pixi-iife 互斥", file=sys.stderr)
        return 2
    root = Path(root).resolve()
    if "--rebuild-pixi-iife" in argv:
        try:
            _rebuild_pixi_iife()
        except (OSError, ValueError, subprocess.CalledProcessError) as exc:
            print(f"build_theme_engine: {exc}", file=sys.stderr)
            return 1
        return 0
    check_only = "--check" in argv
    target = root / "theme-engine.js"
    try:
        expected, count = assemble_bytes(root)
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"build_theme_engine: {exc}", file=sys.stderr)
        return 1
    current = target.read_bytes() if target.is_file() else None
    if check_only:
        if current != expected:
            print("theme-engine.js 与 src/theme-engine/ 源码不一致（请运行 python3 scripts/build_theme_engine.py）", file=sys.stderr)
            return 1
        return 0
    if current != expected:
        target.parent.mkdir(parents=True, exist_ok=True)
        # 2.1 A07-03：原子写（同目录 mkstemp 暂存＋os.replace）——中断不留半截正本
        # （与 deploy_hot/install_file 同款；write_bytes 先截断后写，磁盘满/被杀留半截字节）。
        fd, staging = tempfile.mkstemp(prefix="." + target.name + ".", dir=str(target.parent))
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(expected)
            os.replace(staging, target)
        finally:
            try:
                os.unlink(staging)
            except OSError:
                pass
        print(f"已从 {count} 个模块构建 {target.relative_to(root)}（{len(expected)} 字节）")
    else:
        print(f"{target.relative_to(root)} 已是最新（{count} 个模块）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
