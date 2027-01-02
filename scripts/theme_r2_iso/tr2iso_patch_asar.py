#!/usr/bin/env python3
"""Equal-length in-place patch of the loader injection line inside a COPIED app.asar.

Only ever run against the isolated copy at $TR2_ISO_ROOT/ZCode.app (roots.py). Asserts
the target is inside the isolated copy (never the real /Applications app) and that the
replacement has identical byte length: the synthetic HOME (TR2_HOME) must have the SAME
BYTE LENGTH as the real HOME (11 bytes on this machine, e.g. a 4-char prefix + 7 chars)
because the loader's file:// path is rewritten in place without shifting any asar offset.
"""
import mmap
import os
import sys

import roots

SUFFIX = "/.zcode/zcode-token-usage-statusbar/inject-main.cjs"

REAL_HOME = roots.real_home()
HOM = roots.require_home()

REAL = ("file://" + REAL_HOME + SUFFIX).encode("utf-8")
ISO = ("file://" + HOM + SUFFIX).encode("utf-8")

if len(HOM) != len(REAL_HOME) or len(REAL) != len(ISO):
    sys.exit(
        "refusing: TR2_HOME (%d bytes) must have the SAME BYTE LENGTH as the real HOME "
        "%r (%d bytes) — the asar loader file:// path is rewritten in place at equal "
        "length so every asar offset stays valid (the real HOME on this machine is 11 "
        "bytes; e.g. an 11-char synthetic HOME)."
        % (len(HOM), REAL_HOME, len(REAL_HOME)))
if os.path.realpath(HOM) == REAL_HOME:
    sys.exit("refusing: TR2_HOME resolves to the real HOME")

target = sys.argv[1]
iso_asar = os.path.join(roots.require_iso_root(), "ZCode.app", "Contents", "Resources", "app.asar")
assert os.path.realpath(target) == os.path.realpath(iso_asar), target
assert not os.path.realpath(target).startswith("/Applications/"), "refusing to touch the real app"

with open(target, "r+b") as f:
    mm = mmap.mmap(f.fileno(), 0)
    try:
        n_real = 0
        pos = mm.find(REAL)
        while pos != -1:
            n_real += 1
            pos = mm.find(REAL, pos + 1)
        n_iso = 0
        pos = mm.find(ISO)
        while pos != -1:
            n_iso += 1
            pos = mm.find(ISO, pos + 1)
        if n_real == 0 and n_iso == 1:
            print("already patched")
            sys.exit(0)
        assert n_real == 1 and n_iso == 0, f"unexpected occurrence counts real={n_real} iso={n_iso}"
        pos = mm.find(REAL)
        mm[pos:pos + len(REAL)] = ISO
        mm.flush()
        print(f"patched at offset {pos}: {len(REAL)} bytes")
    finally:
        mm.close()
