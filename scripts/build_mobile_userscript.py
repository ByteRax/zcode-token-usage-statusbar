#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""拼接远控传输分片并内嵌完整的桌面 overlay，生成正式版和调试版油猴脚本。

不读取可能滞后的根 overlay.js；通过 build_overlay.assemble_bytes 取得含 VERSION
台账折叠的桌面完整输出。运行时不下载代码，也不提取/复制 CSS、图标或设置子集。

产物不入库：默认写到仓库根 dist/（已忽略），
--out-dir 指定其它目录；正式发版由 release_tool.py publish 调用 build() 现建并上传。

用法：
  python3 scripts/build_mobile_userscript.py                                # 构建到 dist/
  python3 scripts/build_mobile_userscript.py --out-dir <目录>
  python3 scripts/build_mobile_userscript.py --check [--out-dir <目录>]     # 只读核对，不写文件
"""
import importlib.util
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC_DIR = ROOT / "src" / "mobile"
OVERLAY_SRC_DIR = ROOT / "src" / "overlay"
DEFAULT_OUT_DIR = ROOT / "dist"
RELEASE_NAME = "zusage-mobile.user.js"
DEBUG_NAME = "zusage-mobile.debug.user.js"
# 两变体各自指向最新正式 Release 的同名资产：调试版更新后仍是调试版。
# 仓库全名取自同目录 repo_identity.py 单点常量（载入点已登记 release_tool.userscript_inputs）；
# 仓库名翻转只改那一处，本文件不再硬编码仓名。
_REPO_IDENTITY_SPEC = importlib.util.spec_from_file_location(
    "_repo_identity", Path(__file__).with_name("repo_identity.py"))
_repo_identity = importlib.util.module_from_spec(_REPO_IDENTITY_SPEC)
_REPO_IDENTITY_SPEC.loader.exec_module(_repo_identity)
ASSET_BASE = _repo_identity.RELEASES_LATEST_BASE
RELEASE_URL = ASSET_BASE + RELEASE_NAME
DEBUG_URL = ASSET_BASE + DEBUG_NAME
PART_RE = re.compile(r"^[0-9]{2}-[A-Za-z0-9_-]+\.js$")
PLACEHOLDER_RE = re.compile(r"\b__ZM_[A-Z0-9_]+__\b")
DEBUG_NAME_REPL = (
    "// @name         ZCode 用量状态条（远控中继接收端）",
    "// @name         ZCode 用量状态条（远控中继接收端·调试版）",
)
DEBUG_DESC = "// @description  调试版：默认显示排障面板（帧统计/overlay 加载状态）；日常使用请安装正式版 zusage-mobile.user.js"


class BuildError(Exception):
    pass


def assemble_mobile(src_dir=SRC_DIR):
    src_dir = Path(src_dir)
    try:
        files = sorted(p for p in src_dir.iterdir() if p.is_file() and p.suffix == ".js")
        strays = [p.name for p in files if not PART_RE.fullmatch(p.name)]
        if strays:
            raise BuildError("mobile 分片命名须匹配 [0-9][0-9]-*.js: " + ", ".join(strays))
        if not files:
            raise BuildError("未找到任何 mobile 模块源码: " + str(src_dir))
        chunks = []
        for part in files:
            data = part.read_bytes()
            if not data:
                raise BuildError("mobile 模块源码为空: " + part.name)
            chunks.append(data.decode("utf-8"))
        return "".join(chunks)
    except (OSError, UnicodeDecodeError) as exc:
        raise BuildError(str(exc)) from None


def desktop_bytes(src_dir=OVERLAY_SRC_DIR):
    """加载构建器本身，复用其唯一的组装与 VERSION 台账折叠实现。

    主题按需下载架构（specs/theme-on-demand.md §3.4）：Pixi 与 SnowTale 场景整体改为独立签名包
    按需下载，主包 overlay 只保留 9 个主题常驻分片（05-theme-{catalog,thumbnail,external,client,
    session,draft,stats,center,env-lease}）。mobile 宿主对可下载主题三重 fail-closed
    （包内网关拒绝移动端、session current()、油猴 loader 置位的 mobileMode），这些分片在
    移动端是不可达死代码，不随油猴脚本分发（exclude_prefixes=("05-theme",) 不变）。保留分片对
    主题符号的引用全部带 typeof 守卫或位于主题设置段（zuThemeCenterHtml 缺席时整段不渲染），
    排除后无悬空引用。"""
    # 2.3-rt2 P1：compile 已读字节执行，绕开 __pycache__ 预置读通道
    overlay_builder_path = ROOT / "scripts" / "build_overlay.py"
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(
        "_mobile_build_overlay", overlay_builder_path))
    exec(compile(overlay_builder_path.read_bytes(), str(overlay_builder_path), "exec"),
         module.__dict__)
    try:
        data, _ = module.assemble_bytes(src_dir, exclude_prefixes=("05-theme",))
        return data
    except (OSError, ValueError, UnicodeDecodeError) as exc:
        raise BuildError("desktop overlay: " + str(exc)) from None


def replace_once(src, old, new, label):
    count = src.count(old)
    if count != 1:
        raise BuildError(f"{label} 替换点应恰有 1 处，实际 {count}")
    return src.replace(old, new, 1)


def overlay_literal(overlay_text):
    """桌面 overlay 内嵌进油猴脚本时的唯一字面量编码实现；release_tool 的发布一致性核对复用同一份，
    两边漂移会在 tests/test_release_tool.py 红。保留 UTF-8 中文免去 \\uXXXX 膨胀，仅转义 </ 与行分隔符。"""
    return (
        json.dumps(overlay_text, ensure_ascii=False)
        .replace("</", "<\\/")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def assemble(src_dir=SRC_DIR, overlay_src_dir=OVERLAY_SRC_DIR):
    """返回两种油猴脚本共用的源码，可指定输入路径。"""
    src = assemble_mobile(src_dir)
    # 只检查油猴脚本源码；桌面完整代码作为不透明字符串嵌入，不扫描其注释或字符串。
    executable = re.sub(r"/\*[\s\S]*?\*/|(?m:^[ \t]*//[^\n]*)", "", src)
    for declaration in ("var OVERLAY_CODE = __ZM_OVERLAY_SOURCE__;", "var DEBUG_BUILD = __ZM_DEBUG__;"):
        executable = executable.replace(declaration, "")
    residue = PLACEHOLDER_RE.findall(executable)
    if residue:
        raise BuildError("构建占位符残留: " + ", ".join(sorted(set(residue))))
    overlay = desktop_bytes(overlay_src_dir)
    literal = overlay_literal(overlay.decode("utf-8"))
    src = replace_once(src, "var OVERLAY_CODE = __ZM_OVERLAY_SOURCE__;",
                       "var OVERLAY_CODE = " + literal + ";", "__ZM_OVERLAY_SOURCE__")
    return src


def finalize(common_src, debug):
    src = replace_once(common_src, "var DEBUG_BUILD = __ZM_DEBUG__;",
                       "var DEBUG_BUILD = " + ("true" if debug else "false") + ";", "__ZM_DEBUG__")
    for prefix in ("// @downloadURL  ", "// @updateURL    "):
        src = replace_once(src, prefix + RELEASE_URL, prefix + (DEBUG_URL if debug else RELEASE_URL), prefix.strip())
    if debug:
        src = replace_once(src, *DEBUG_NAME_REPL, "调试版 @name")
        header, end, body = src.partition("// ==/UserScript==")
        if not end:
            raise BuildError("油猴脚本缺少元数据结束标记")
        header, count = re.subn(r"(?m)^// @description[ \t]+[^\r\n]*", DEBUG_DESC, header)
        if count != 1:
            raise BuildError(f"调试版 @description 替换点应恰有 1 处，实际 {count}")
        src = header + end + body
    return src


def build(root=ROOT):
    """按 root 下的源码组装两变体，返回 [(文件名, 字节)]；两变体都组装成功才返回，不写文件。"""
    root = Path(root)
    common = assemble(root / "src" / "mobile", root / "src" / "overlay")
    return [(RELEASE_NAME, finalize(common, False).encode("utf-8")),
            (DEBUG_NAME, finalize(common, True).encode("utf-8"))]


def parse_args(argv):
    """返回 (只读核对, 输出目录或 None)。只认 --check 与 --out-dir <目录>。"""
    check_only, out_dir, pending = False, None, False
    for arg in argv:
        if pending:
            out_dir, pending = arg, False
        elif arg == "--check":
            check_only = True
        elif arg == "--out-dir":
            pending = True
        elif arg.startswith("--out-dir="):
            out_dir = arg[len("--out-dir="):]
        else:
            raise BuildError("未知参数 " + arg + "（仅支持 --check、--out-dir <目录>）")
    if pending:
        raise BuildError("--out-dir 后缺少目录")
    if out_dir is not None and not out_dir.strip():
        raise BuildError("--out-dir 的目录不能为空")
    return check_only, out_dir


def main(argv=None, root=ROOT):
    argv = sys.argv[1:] if argv is None else list(argv)
    try:
        check_only, out_dir = parse_args(argv)
    except BuildError as exc:
        print("build_mobile_userscript: " + str(exc), file=sys.stderr)
        return 2
    root = Path(root)
    try:
        variants = build(root)
    except BuildError as exc:
        print("build_mobile_userscript: " + str(exc), file=sys.stderr)
        return 1
    # 相对路径按调用方的工作目录解析；默认落仓库根 dist/，不在仓库根留产物。
    out_dir = Path(out_dir) if out_dir is not None else root / DEFAULT_OUT_DIR.name
    failed = False
    try:
        if not check_only:
            out_dir.mkdir(parents=True, exist_ok=True)
        for name, expected in variants:
            target = out_dir / name
            current = target.read_bytes() if target.is_file() else None
            if check_only:
                if current != expected:
                    print(target.name + " 与油猴脚本分片及内嵌桌面 overlay 不一致（请运行构建脚本）", file=sys.stderr)
                    failed = True
            elif current != expected:
                target.write_bytes(expected)
                print(f"已构建 {target.name}（{len(expected)} 字节）")
            else:
                print(target.name + " 已是最新")
    except OSError as exc:
        print("build_mobile_userscript: " + str(exc), file=sys.stderr)
        return 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
