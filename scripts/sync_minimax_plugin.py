"""Compatibility entry for the original basic and enhanced desktop previews."""

import argparse
import sys
from pathlib import Path

from build_minimax import ROOT, sync


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--output-dir", type=Path, default=ROOT.parent / "minimax-statusbar-preview")
    parser.add_argument("--check", action="store_true")
    options = parser.parse_args()
    try:
        return sync(options.output_dir, options.check)
    except (OSError, ValueError) as error:
        print(f"MiniMax Code package error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
