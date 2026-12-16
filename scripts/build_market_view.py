#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""零依赖拼接脚本：将 src/market-view/[0-9][0-9]-*.js 按文件名序拼接为
plugins/zcode-token-usage-statusbar/extension-view-market.js。

规格：specs/market-v4-bridge-contract.md（文件头注释即拆分依据）。
- 产物是宿主按纯文本读取的单文件沙箱页面（HTML 文档，.js 后缀只在野旧版解包器的放行规则），
  不是 JavaScript：本脚本只拼接、不改写内容，也不要对产物做语法检查。
- src/market-view/ 是排他目录：里面出现任何不匹配 `^[0-9][0-9]-[A-Za-z0-9_-]+\\.js$` 的条目
  （含子目录）一律报错，防止分片被静默丢掉或把内容挪进未拼接的文件。
- 逐分片检查：非空、UTF-8、末尾换行、无 CRLF。
- --check 逐字节一致，由 sync_plugin.py 串联调用；除 --check 外不接受参数。Python 3.8 兼容、零依赖。

用法：
  python3 scripts/build_market_view.py          # 从 src/market-view/ 生成插件目录里的视图页
  python3 scripts/build_market_view.py --check  # 仅校验视图页是否与分片源码逐字节一致
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC_DIRNAME = "market-view"
TARGET_RELPATH = Path("plugins") / "zcode-token-usage-statusbar" / "extension-view-market.js"
PART_RE = re.compile(r"^\d\d-[A-Za-z0-9_-]+\.js$")


def list_parts(src_dir):
    """按文件名序列出分片；目录里有任何不匹配命名的条目即报错（排他目录，不静默跳过）。"""
    src_dir = Path(src_dir)
    if not src_dir.is_dir():
        return []
    strays = sorted(p.name + ("/" if p.is_dir() else "") for p in src_dir.iterdir() if not PART_RE.match(p.name))
    if strays:
        raise ValueError(
            f"{src_dir} 下存在不匹配分片命名 NN-*.js 的条目"
            f"（不会参与拼接，为防静默丢片请改名或移除）: {', '.join(strays)}"
        )
    return sorted(p for p in src_dir.iterdir() if p.is_file() and PART_RE.match(p.name))


def assemble_bytes(root=ROOT):
    src_dir = Path(root).resolve() / "src" / SRC_DIRNAME
    parts = list_parts(src_dir)
    if not parts:
        raise FileNotFoundError(f"未找到任何视图页分片源码: {src_dir}")
    chunks = []
    for part in parts:
        data = part.read_bytes()
        if not data:
            raise ValueError(f"视图页分片为空: {part.name}")
        try:
            data.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"分片非 UTF-8: {part.name}: {exc}") from None
        if not data.endswith(b"\n"):
            raise ValueError(f"视图页分片末尾缺换行（拼接会把下一分片首行粘到本行尾）: {part.name}")
        if b"\r\n" in data:
            raise ValueError(f"视图页分片含 CRLF（.gitattributes 固定 LF）: {part.name}")
        chunks.append(data)
    return b"".join(chunks), parts


def main(argv=None, root=ROOT):
    argv = sys.argv[1:] if argv is None else list(argv)
    unknown = [a for a in argv if a != "--check"]
    if unknown:
        print(f"build_market_view: 未知参数 {' '.join(unknown)}（仅支持 --check）", file=sys.stderr)
        return 2
    check_only = "--check" in argv
    root = Path(root).resolve()
    target = root / TARGET_RELPATH
    try:
        expected, parts = assemble_bytes(root)
    except (OSError, ValueError, UnicodeDecodeError) as exc:
        print(f"build_market_view: {exc}", file=sys.stderr)
        return 1
    current = target.read_bytes() if target.is_file() else None
    if check_only:
        if current != expected:
            print(
                f"{TARGET_RELPATH} 与 src/{SRC_DIRNAME}/ 分片源码不一致（请运行 python3 scripts/build_market_view.py 或 python3 sync_plugin.py）",
                file=sys.stderr,
            )
            return 1
        return 0
    if current != expected:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(expected)
        print(f"已从 {len(parts)} 个分片构建 {TARGET_RELPATH}（{len(expected)} 字节）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
