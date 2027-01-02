# roots.sh — single source of truth for the theme-r2 isolated-instance roots and ports.
# Sourced by tr2iso.sh (and usable by any shell in this toolchain).
#
# Root paths come ONLY from the environment: repo convention CV-29 forbids hardcoded
# temp-dir paths in scripts/**, and mktemp self-provisioning is the only sanctioned
# fallback — it cannot guarantee the equal-length HOME contract (the asar loader
# file:// path is rewritten in place at equal byte length), so unset roots fail loud
# instead of guessing. Ports fall back to the eighth-set defaults.

TR2_CDP_PORT="${TR2_CDP_PORT:-9405}"              # isolated instance CDP (never 9229)
TR2_MODEL_PORT="${TR2_MODEL_PORT:-9406}"          # loopback fake model (fake_openai.py)
TR2_INSPECTOR_PORT="${TR2_INSPECTOR_PORT:-9407}"  # main-process inspector (loopback only)
TR2_ORIGIN_PORT="${TR2_ORIGIN_PORT:-8471}"        # loopback HTTPS release origin

tr2_roots_hint() {
  echo "roots.sh: $1 is not set. Export the isolated-instance roots first, e.g.:" >&2
  echo "  export TR2_ISO_ROOT=<app-copy root>   # the instance app lives at \$TR2_ISO_ROOT/ZCode.app" >&2
  echo "  export TR2_HOME=<synthetic HOME>      # same byte length as the real HOME" >&2
}

# Call (with || exit 1) in every tr2iso.sh action that touches the roots.
tr2_require_roots() {
  local ok=1
  [ -n "${TR2_ISO_ROOT:-}" ] || { tr2_roots_hint TR2_ISO_ROOT; ok=0; }
  [ -n "${TR2_HOME:-}" ] || { tr2_roots_hint TR2_HOME; ok=0; }
  [ "$ok" -eq 1 ] || return 1
}
