#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""零依赖拼接脚本：将 src/market/[0-9][0-9]-*.cjs 按序拼接为根目录单文件 market-client.cjs。

市场行情中心数据层（specs/market-center.md，草案阶段）：分片共享一个闭包作用域，
头部与常量归一（00）、品种代码表（01）、受限传输（02）、免费源（03）、金十源（04）、
源管理器（05）、客户端工厂与命令行入口（06）。
`--check` 校验 src/market/ 拼接结果与根 market-client.cjs 逐字节一致。
注意：草案阶段未登记任何分发清单（不进插件包、不进运行目录）。

用法：
  python3 scripts/build_market.py          # 从 src/market/*.cjs 生成根 market-client.cjs
  python3 scripts/build_market.py --check  # 仅校验根 market-client.cjs 是否与模块源码一致
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC_DIR = ROOT / "src" / "market"
TARGET = ROOT / "market-client.cjs"
PART_RE = re.compile(r"^[0-9]{2}-[A-Za-z0-9_-]+\.cjs$")


def list_parts(src_dir=SRC_DIR):
    src_dir = Path(src_dir)
    if not src_dir.is_dir():
        return []
    return sorted(p for p in src_dir.iterdir() if p.is_file() and PART_RE.match(p.name))


def assemble_bytes(src_dir=SRC_DIR):
    src_dir = Path(src_dir)
    strays = sorted(p.name for p in src_dir.glob("*.cjs") if p.is_file() and not PART_RE.match(p.name))
    if strays:
        raise ValueError(
            f"{src_dir} 下存在不匹配分片命名 [0-9][0-9]-*.cjs 的 .cjs 文件"
            f"（不会参与拼接，为防静默丢片请改名或移除）: {', '.join(strays)}"
        )
    parts = list_parts(src_dir)
    if not parts:
        raise FileNotFoundError(f"未找到任何 market 模块源码: {src_dir}")
    chunks = []
    for part in parts:
        data = part.read_bytes()
        if not data:
            raise ValueError(f"market 模块源码为空: {part.name}")
        try:
            data.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"分片非 UTF-8: {part.name}: {exc}") from None
        if not data.endswith(b"\n"):
            raise ValueError(f"market 分片末尾缺换行（拼接会把下一分片首行粘到本行尾）: {part.name}")
        if b"\r\n" in data:
            raise ValueError(f"market 分片含 CRLF（.gitattributes 固定 LF）: {part.name}")
        chunks.append(data)
    return b"".join(chunks), parts


def main(argv=None, root=ROOT):
    argv = sys.argv[1:] if argv is None else list(argv)
    unknown = [a for a in argv if a != "--check"]
    if unknown:
        print(f"build_market: 未知参数 {' '.join(unknown)}（仅支持 --check）", file=sys.stderr)
        return 2
    check_only = "--check" in argv
    root = Path(root).resolve()
    src_dir = root / "src" / "market"
    target = root / "market-client.cjs"
    try:
        expected, parts = assemble_bytes(src_dir)
    except (OSError, ValueError, UnicodeDecodeError) as exc:
        print(f"build_market: {exc}", file=sys.stderr)
        return 1
    current = target.read_bytes() if target.is_file() else None
    if check_only:
        if current != expected:
            print(
                "market-client.cjs 与 src/market/ 模块源码不一致（请运行 python3 scripts/build_market.py）",
                file=sys.stderr,
            )
            return 1
        return 0
    if current != expected:
        target.write_bytes(expected)
        print(f"已从 {len(parts)} 个模块构建 market-client.cjs（{len(expected)} 字节）")
    else:
        print(f"market-client.cjs 已是最新（{len(parts)} 个模块，{len(expected)} 字节）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
