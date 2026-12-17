#!/usr/bin/env python3
"""Build the theme main-process files from their single source of truth.

主题域 domain-theme.cjs 与随行模块同口径：源在 src/，运行目录副本由本脚本生成。
JS 运行目录副本与 overlay.js 产物同口径：strip_js_comments 只去注释、不动空白与换行
（node --check 仍须通过）；Python worker 不剥注释。"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from js_strip_comments import strip_js_comments

SOURCES = {
    "domain-theme.cjs": ("src/domain-theme.cjs", b""),   # 按需交付域：运行副本去注释（常驻四桶按运行副本计）
    "theme-contract.cjs": ("src/theme-contract.cjs", b""),
    "theme-json.cjs": ("src/theme-json.cjs", b""),
    "theme-store.cjs": ("src/theme-store.cjs", b""),
    "theme-store-worker.py": ("src/theme-store-worker.py", b""),
}


def render(path, suffix):
    data = path.read_bytes() + suffix
    if path.suffix == ".py":
        return data
    return strip_js_comments(data.decode("utf-8")).encode("utf-8")


def main(argv=None, root=ROOT):
    argv = sys.argv[1:] if argv is None else list(argv)
    if any(arg != "--check" for arg in argv):
        print("build_theme: only --check is supported", file=sys.stderr)
        return 2
    root = Path(root)
    try:
        for name, (source, suffix) in SOURCES.items():
            content = render(root / source, suffix)
            target = root / name
            if not target.is_file() or target.read_bytes() != content:
                if "--check" in argv:
                    print(f"build_theme: {name} is out of date", file=sys.stderr)
                    return 1
                target.write_bytes(content)
    except OSError as exc:
        print(f"build_theme: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
