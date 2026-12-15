#!/usr/bin/env python3
"""Build the theme main-process files from their single source of truth."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCES = {
    "theme-contract.cjs": ("src/overlay/05-theme-config.js", b"\nmodule.exports = { zuThemeConfigContract };\n"),
    "theme-json.cjs": ("src/theme-json.cjs", b""),
    "theme-store.cjs": ("src/theme-store.cjs", b""),
    "theme-store-worker.py": ("src/theme-store-worker.py", b""),
}


def main(argv=None, root=ROOT):
    argv = sys.argv[1:] if argv is None else list(argv)
    if any(arg != "--check" for arg in argv):
        print("build_theme: only --check is supported", file=sys.stderr)
        return 2
    root = Path(root)
    try:
        for name, (source, suffix) in SOURCES.items():
            content = (root / source).read_bytes() + suffix
            target = root / name
            if "--check" in argv:
                if not target.is_file() or target.read_bytes() != content:
                    print(f"build_theme: {name} is out of date", file=sys.stderr)
                    return 1
            elif not target.is_file() or target.read_bytes() != content:
                target.write_bytes(content)
    except OSError as exc:
        print(f"build_theme: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
