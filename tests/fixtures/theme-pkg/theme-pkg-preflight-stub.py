#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""发布链测试夹具里的 scripts/theme_pkg.py 替身（specs/theme-on-demand.md §13）。

release_tool.py preflight 经 run() 调「被发布仓库自己的」scripts/theme_pkg.py release-inputs；
发布夹具是临时最小仓库，不带主题源与信任根，真裁决器在那里必红。夹具放本替身只为让发布流程
用例跑通：它对 check／release-inputs 一律退出 0，不证明任何包事实。真裁决器的行为由
tests/test_theme_pkg.py（含 release-inputs 拒绝占位／测试信任根）与
tests/test_release_integration.py 的 T32 用例（在真仓库上跑）覆盖。"""
import sys


def main(argv=None, root=None):
    del argv, root
    return 0


def _cli(argv):
    command = argv[0] if argv else ""
    if command not in ("check", "release-inputs"):
        print("theme_pkg stub: unknown command %r" % command, file=sys.stderr)
        return 2
    print("theme_pkg stub: %s ok" % command)
    return 0


if __name__ == "__main__":
    sys.exit(_cli(sys.argv[1:]))
