#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""零依赖拼接脚本：将 src/market/{core,transport,providers,services,gateway,lifecycle}/NN-*.cjs
按固定顺序 core→transport→providers→services→gateway→lifecycle 拼接为
plugins/zcode-token-usage-statusbar/market-engine.cjs（每目录内按文件名字典序）。

规格：specs/market-center.md §3/D03、specs/market-engine.md 分册。
- 某个子目录不存在就跳过（分阶段交付：gateway / lifecycle 后行）。
- 任一存在的层目录里出现不匹配 `^\\d\\d-[A-Za-z0-9_-]+\\.cjs$` 的 .cjs 文件要报错（防静默丢片）。
- 逐文件检查：非空、UTF-8、末尾换行、无 CRLF。
- 产物里的 module.exports 由 lifecycle 层负责；本脚本只拼接，不改写内容。
- --check 逐字节一致；除 --check 外不接受参数。Python 3.8 兼容、零依赖。

用法：
  python3 scripts/build_market.py          # 从 src/market/ 子目录生成插件目录产物
  python3 scripts/build_market.py --check  # 仅校验产物是否与模块源码逐字节一致
"""
import importlib.util
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MARKET_SRC = ROOT / "src" / "market"
TARGET = ROOT / "plugins" / "zcode-token-usage-statusbar" / "market-engine.cjs"
LAYER_ORDER = ["core", "transport", "providers", "services", "gateway", "lifecycle"]
PART_RE = re.compile(r"^\d\d-[A-Za-z0-9_-]+\.cjs$")


def list_layer_parts(layer_dir):
    layer_dir = Path(layer_dir)
    if not layer_dir.is_dir():
        return []
    strays = sorted(p.name for p in layer_dir.glob("*.cjs") if p.is_file() and not PART_RE.match(p.name))
    if strays:
        raise ValueError(
            f"{layer_dir} 下存在不匹配分片命名 NN-*.cjs 的 .cjs 文件"
            f"（不会参与拼接，为防静默丢片请改名或移除）: {', '.join(strays)}"
        )
    return sorted(p for p in layer_dir.iterdir() if p.is_file() and PART_RE.match(p.name))


def _strip_js_comments(text):
    """去注释：按路径载入同目录共享模块 scripts/js_strip_comments.py，用到时才载入——不依赖调用方把 scripts/
    放进 sys.path，局部检出（只拷了构建脚本、分片数不足以触发去注释的树）也不会在导入期缺文件。"""
    path = Path(__file__).resolve().with_name("js_strip_comments.py")
    # 2.3-rt2 P1：从刚读到的字节 compile 执行，绕开 __pycache__ 预置 pyc 读通道
    code = compile(path.read_bytes(), str(path), "exec")
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location("js_strip_comments", path))
    exec(code, module.__dict__)
    return module.strip_js_comments(text)


def assemble_bytes(root=ROOT, strip_comments=True):
    root = Path(root)
    chunks = []
    total = 0
    for layer in LAYER_ORDER:
        layer_dir = root / "src" / "market" / layer
        parts = list_layer_parts(layer_dir)   # 目录不存在 → []（跳过该层）
        for part in parts:
            data = part.read_bytes()
            if not data:
                raise ValueError(f"market 模块源码为空: {part}")
            try:
                data.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise ValueError(f"分片非 UTF-8: {part.name}: {exc}") from None
            if not data.endswith(b"\n"):
                raise ValueError(f"market 分片末尾缺换行（拼接会把下一分片首行粘到本行尾）: {part.name}")
            if b"\r\n" in data:
                raise ValueError(f"market 分片含 CRLF（.gitattributes 固定 LF）: {part.name}")
            chunks.append(data)
            total += 1
    if total == 0:
        raise FileNotFoundError(f"未找到任何 market 模块源码: {root / 'src' / 'market'}")
    raw_bytes = b"".join(chunks)
    if strip_comments:
        return _strip_js_comments(raw_bytes.decode("utf-8")).encode("utf-8"), total
    return raw_bytes, total


def main(argv=None, root=ROOT):
    argv = sys.argv[1:] if argv is None else list(argv)
    unknown = [a for a in argv if a != "--check"]
    if unknown:
        print(f"build_market: 未知参数 {' '.join(unknown)}（仅支持 --check）", file=sys.stderr)
        return 2
    check_only = "--check" in argv
    root = Path(root).resolve()
    target = root / "plugins" / "zcode-token-usage-statusbar" / "market-engine.cjs"
    try:
        expected, count = assemble_bytes(root)
    except (OSError, ValueError, UnicodeDecodeError) as exc:
        print(f"build_market: {exc}", file=sys.stderr)
        return 1
    current = target.read_bytes() if target.is_file() else None
    if check_only:
        if current != expected:
            print(
                "market-engine.cjs 与 src/market/ 模块源码不一致（请运行 python3 scripts/build_market.py）",
                file=sys.stderr,
            )
            return 1
        return 0
    if current != expected:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(expected)
        print(f"已从 {count} 个模块构建 {target.relative_to(root)}（{len(expected)} 字节）")
    else:
        print(f"{target.relative_to(root)} 已是最新（{count} 个模块，{len(expected)} 字节）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
