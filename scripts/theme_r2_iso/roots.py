#!/usr/bin/env python3
"""roots.py — single source of truth for the theme-r2 isolated-instance roots and ports.

Sibling of roots.mjs / roots.sh. Root paths come ONLY from the environment: repo
convention CV-29 forbids hardcoded temp-dir paths in scripts/**, and mktemp
self-provisioning cannot guarantee the equal-length HOME contract (the asar loader
file:// path is rewritten in place at equal byte length), so missing roots are a hard
error. Ports fall back to the eighth-set defaults.
"""
import os
import sys

CDP_PORT_DEFAULT = 9405
MODEL_PORT_DEFAULT = 9406
INSPECTOR_PORT_DEFAULT = 9407
ORIGIN_PORT_DEFAULT = 8471


def _die(name):
    sys.exit("roots.py: %s is not set. Export the isolated-instance roots first, e.g.:\n"
             "  export TR2_ISO_ROOT=<app-copy root>   # the instance app lives at $TR2_ISO_ROOT/ZCode.app\n"
             "  export TR2_HOME=<synthetic HOME>      # same byte length as the real HOME" % name)


def home():
    """Synthetic HOME (TR2_HOME) as given, or None. Deliberately NOT realpath'd:
    process env shows the literal value passed at launch."""
    return os.environ.get("TR2_HOME") or None


def iso_root():
    """Isolated app-copy root (TR2_ISO_ROOT), or None."""
    return os.environ.get("TR2_ISO_ROOT") or None


def require_home():
    v = home()
    if not v:
        _die("TR2_HOME")
    return v


def require_iso_root():
    v = iso_root()
    if not v:
        _die("TR2_ISO_ROOT")
    return v


def real_home():
    """Realpath of the caller's real HOME — the equal-length reference."""
    return os.path.realpath(os.path.expanduser("~"))


def _int_env(name, dflt):
    raw = os.environ.get(name)
    if raw is None or raw == "":
        return dflt
    try:
        n = int(raw)
    except ValueError:
        sys.exit("roots.py: %s must be an integer, got: %s" % (name, raw))
    if n <= 0:
        sys.exit("roots.py: %s must be a positive integer, got: %s" % (name, raw))
    return n


def cdp_port():
    return _int_env("TR2_CDP_PORT", CDP_PORT_DEFAULT)


def model_port():
    return _int_env("TR2_MODEL_PORT", MODEL_PORT_DEFAULT)


def inspector_port():
    return _int_env("TR2_INSPECTOR_PORT", INSPECTOR_PORT_DEFAULT)


def origin_port():
    return _int_env("TR2_ORIGIN_PORT", ORIGIN_PORT_DEFAULT)


def tls_dir():
    root = iso_root()
    return os.path.join(root, "tls") if root else None
