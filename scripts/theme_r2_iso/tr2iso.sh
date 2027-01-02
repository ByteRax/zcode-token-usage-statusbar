#!/bin/bash
# Theme Engine 2.1 R2 · A07 专用隔离 ZCode 实例（第八套；与 9335/9337/9355/9365/9375/9385/9395 各套及其 HOME、app 副本完全分开）。
# 根路径全部来自环境变量（见 roots.sh，无字面默认值）：TR2_ISO_ROOT=app 副本根（实例 app 在 $TR2_ISO_ROOT/ZCode.app）、
# TR2_HOME=合成 HOME（必须与真实 HOME 等长——本机 11 字节——asar 里的 loader 路径才能等长原地改写）。
# CDP $TR2_CDP_PORT、假模型 $TR2_MODEL_PORT、inspector $TR2_INSPECTOR_PORT、回环 HTTPS 发布源 $TR2_ORIGIN_PORT。
# 绝不写 /Applications/ZCode.app 与真实 HOME。
# 用法：tr2iso.sh setup | sync | trust | origin | originstop | release | provider | fake | fakestop | launch | stop | status
set -euo pipefail
SCRATCH="$(cd "$(dirname "$0")" && pwd)"
. "$SCRATCH/roots.sh"
ISO=${TR2_ISO_ROOT:-}
HOM=${TR2_HOME:-}
WT=${TR2_WT:-$(cd "$SCRATCH/../.." && pwd)}
PLUG="$WT/plugins/zcode-token-usage-statusbar"
APP="$ISO/ZCode.app"
ASAR="$APP/Contents/Resources/app.asar"
REALASAR=/Applications/ZCode.app/Contents/Resources/app.asar
PORT=$TR2_CDP_PORT
MODELPORT=$TR2_MODEL_PORT
ORIGINPORT=$TR2_ORIGIN_PORT
MKT=zusage-tr2
VER=1.5.44-tr2

case "${1:-}" in
setup)
  tr2_require_roots || exit 1
  REALHOMLEN=$(python3 -c 'import os; print(len(os.path.realpath(os.path.expanduser("~"))))')
  [ "${#HOM}" -eq "$REALHOMLEN" ] || { echo "TR2_HOME must be the same byte length as the real HOME ($REALHOMLEN) — the asar loader file:// path is rewritten in place at equal length (an 11-char synthetic HOME on this machine)"; exit 1; }
  mkdir -p "$ISO" "$HOM/.zcode/v2" "$HOM/.zcode/cli/plugins" "$HOM/.zcode/zcode-token-usage-statusbar" "$ISO/proj"
  REALSHA_BEFORE=$(shasum -a 256 "$REALASAR" | cut -d' ' -f1)
  if [ ! -d "$APP" ]; then
    echo "[setup] cloning app (APFS clonefile)…"
    cp -c -R /Applications/ZCode.app "$APP"
  fi
  python3 -B "$SCRATCH/tr2iso_patch_asar.py" "$ASAR"
  echo "[setup] clearing quarantine + ad-hoc re-sign (1-3 min)…"
  xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true
  codesign --force --deep --sign - "$APP" 2>&1 | tail -2
  codesign --verify --deep "$APP" && echo "[setup] signature ok"
  REALSHA_AFTER=$(shasum -a 256 "$REALASAR" | cut -d' ' -f1)
  [ "$REALSHA_BEFORE" = "$REALSHA_AFTER" ] && echo "[setup] real asar untouched ($REALSHA_AFTER)" || { echo "REAL ASAR CHANGED"; exit 1; }
  if [ ! -d "$ISO/proj/alpha/.git" ]; then mkdir -p "$ISO/proj/alpha" && git init -q "$ISO/proj/alpha"; fi
  ;;
sync)
  tr2_require_roots || exit 1
  mkdir -p "$HOM/.zcode/cli/plugins/cache/$MKT/zcode-token-usage-statusbar/$VER" "$ISO/mkt/plugins" \
           "$HOM/.zcode/zcode-token-usage-statusbar" "$HOM/.zcode/v2/extensions" "$HOM/Library/Application Support/ZCode/raxbox-theme"
  rsync -a --delete --exclude '__pycache__' "$PLUG/" "$HOM/.zcode/cli/plugins/cache/$MKT/zcode-token-usage-statusbar/$VER/"
  cp "$WT/marketplace.json" "$ISO/mkt/marketplace.json"
  rm -rf "$ISO/mkt/plugins/zcode-token-usage-statusbar"
  ln -s "$PLUG" "$ISO/mkt/plugins/zcode-token-usage-statusbar"
  python3 -B - "$WT" "$HOM" "$ASAR" "$(command -v python3)" "$MKT" "$VER" "$ISO" <<'PY'
import importlib.util, json, os, shutil, sys, time, uuid
wt, hom, asar, py, mkt, ver, iso = sys.argv[1:8]
spec = importlib.util.spec_from_file_location("sync_plugin_mod", os.path.join(wt, "sync_plugin.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
files = mod.PLUGIN_RUNTIME_FILES
dst = os.path.join(hom, ".zcode", "zcode-token-usage-statusbar")
os.makedirs(dst, exist_ok=True)
missing = []
for f in files:
    src = os.path.join(wt, f)
    if not os.path.exists(src):
        missing.append(f); continue
    shutil.copy2(src, os.path.join(dst, f))
print("[sync] runtime files copied:", len(files) - len(missing), "missing:", missing)
now = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
tid = str(uuid.uuid4())
def w(p, obj):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
plug_id = "zcode-token-usage-statusbar@" + mkt
w(os.path.join(hom, ".zcode/cli/plugins/known_marketplaces.json"), {"version": 1, "marketplaces": [{
    "id": mkt, "source": {"source": "directory", "path": iso + "/mkt"},
    "name": mkt, "description": "isolated theme-r2-a07 evidence marketplace", "addedAt": now, "lastUpdated": now,
    "pluginCount": 1, "cacheTransactionId": tid}]})
w(os.path.join(hom, ".zcode/cli/plugins/installed_plugins.json"), {"version": 1, "plugins": [{
    "id": plug_id, "name": "zcode-token-usage-statusbar", "marketplace": mkt, "version": ver,
    "installPath": os.path.join(hom, ".zcode/cli/plugins/cache", mkt, "zcode-token-usage-statusbar", ver),
    "installedAt": now, "updatedAt": now, "scope": "user", "source": "./plugins/zcode-token-usage-statusbar",
    "cacheTransactionId": tid}]})
w(os.path.join(hom, ".zcode/v2/extensions/grants.json"), {"version": 1, "plugins": {
    plug_id: {"grants": ["sessions.write"], "consentedVersion": ver, "consentedAt": int(time.time() * 1000),
              "consentRevision": 2}}})
cp = os.path.join(hom, ".zcode/cli/config.json")
cli = {}
if os.path.exists(cp):
    try:
        with open(cp, encoding="utf-8") as f:
            cli = json.load(f)
    except Exception:
        cli = {}
if not isinstance(cli, dict): cli = {}
cli.setdefault("plugins", {})
if not isinstance(cli["plugins"], dict): cli["plugins"] = {}
cli["plugins"].setdefault("enabledPlugins", {})
cli["plugins"]["enabledPlugins"][plug_id] = True
w(cp, cli)
cfgp = os.path.join(hom, ".zcode/zcode-token-usage-statusbar/config.json")
w(cfgp, {"python_path": py, "asar_path": asar, "plugin_auto_update": False, "hot_reload": True,
         "quota_enabled": False, "account_hub_enabled": False})
print("[sync] registries written; plugin id", plug_id)
PY
  echo "[sync] plugin + runtime files copied from worktree"
  ;;
provider)
  python3 -B "$SCRATCH/tr2iso_provider.py"
  ;;
fake)
  tr2_require_roots || exit 1
  if lsof -nP -iTCP:$MODELPORT -sTCP:LISTEN -t >/dev/null 2>&1; then echo "[fake] already running on $MODELPORT"; exit 0; fi
  nohup python3 -B "$SCRATCH/fake_openai.py" --port $MODELPORT > "$ISO/fake_openai.log" 2>&1 &
  echo $! > "$ISO/fake.pid"
  sleep 0.6
  lsof -nP -iTCP:$MODELPORT -sTCP:LISTEN >/dev/null 2>&1 && echo "[fake] endpoint up on 127.0.0.1:$MODELPORT pid $(cat "$ISO/fake.pid")" || { echo "[fake] FAILED"; cat "$ISO/fake_openai.log"; exit 1; }
  ;;
fakestop)
  pids=$(lsof -nP -iTCP:$MODELPORT -sTCP:LISTEN -t 2>/dev/null | sort -u || true)
  if [ -n "$pids" ]; then echo "$pids" | xargs kill 2>/dev/null || true; echo "[fakestop] killed: $pids"; else echo "[fakestop] not running"; fi
  ;;
launch)
  tr2_require_roots || exit 1
  OPEN_EXTRA=()
  if [ -f "$ISO/tls/ca.pem" ]; then OPEN_EXTRA+=(--env NODE_EXTRA_CA_CERTS="$ISO/tls/ca.pem"); fi
  open -g -n \
    ${OPEN_EXTRA[@]+"${OPEN_EXTRA[@]}"} \
    --env HOME="$HOM" \
    --env ZCODE_DESKTOP_HOME_DIR="$HOM" \
    --env ZCODE_DESKTOP_USER_DATA_DIR="$HOM/Library/Application Support/ZCode" \
    --env ZCODE_DESKTOP_SESSION_DATA_DIR="$HOM/Library/Application Support/ZCode/session" \
    --env ZUSAGE_PLUGIN_RUNTIME="$HOM/.zcode/zcode-token-usage-statusbar" \
    "$APP" --args "${@:2}" --remote-debugging-port=$PORT --use-mock-keychain \
           --disable-renderer-backgrounding --disable-background-timer-throttling \
           --disable-backgrounding-occluded-windows
  echo "[launch] requested (port $PORT) extra args: ${*:2}"
  ;;
stop)
  pids=$(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t 2>/dev/null | sort -u | tr '\n' ' ' || true)
  if [ -z "${pids:-}" ]; then echo "[stop] not running"; else
    echo "$pids" | xargs kill -TERM 2>/dev/null || true
    for i in $(seq 1 40); do lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1 || break; /bin/sleep 0.25; done
    echo "[stop] TERM sent to: $pids"
  fi
  ;;
status)
  pids=$(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t 2>/dev/null | sort -u | tr '\n' ' ' || true)
  echo "main pids (cdp listener): ${pids:-none}"
  ;;
trust)
  tr2_require_roots || exit 1
  # 生成回环 TLS 信任链与回环信任根，并覆盖「运行目录」与「插件缓存副本」两处 theme-trust.cjs。
  # 忘了这一步实例会按仓库生产信任根去 GitHub 拉真实目录（回放拒绝、渲染端静默无痕）。
  # 注意：theme_pkg.py dev-trust 产物带 test:true，inject-main.cjs loadThemeTrust() 对 test:true
  # 一律按通道未配置处理（面板隐藏联网动作），所以这里由本脚本自产同构根（id=iso-loopback、
  # test:false、仅指向 127.0.0.1 回环源），只写隔离实例两处副本，绝不进仓库。
  mkdir -p "$HOM/.zcode/zcode-token-usage-statusbar" "$HOM/.zcode/cli/plugins/cache/$MKT/zcode-token-usage-statusbar/$VER" "$ISO/trust" "$ISO/tls"
  if [ ! -f "$ISO/tls/ca.pem" ]; then python3 -B "$SCRATCH/make_tls.py" --out "$ISO/tls"; fi
  python3 -B - "$ISO/trust/theme-trust.cjs" "$ORIGINPORT" <<'PY'
import json, sys
out, port = sys.argv[1], sys.argv[2]
doc = {
    "schema": 1, "channel": "stable",
    "sources": [{"id": "iso-loopback", "redirectHosts": [],
                 "catalog": "https://127.0.0.1:%s/stable.json" % port,
                 "objects": "https://127.0.0.1:%s/objects/<assetName>" % port}],
    "test": False,
}
text = ("// Generated by tr2iso.sh trust — ISOLATED loopback trust root (id=iso-loopback).\n"
        "// Only for the eighth-set isolated instance; never commit to the repo.\n"
        "module.exports = " + json.dumps(doc, sort_keys=True) + ";\n")
with open(out, "w", encoding="utf-8") as f:
    f.write(text)
print("trust root written:", out)
PY
  cp "$ISO/trust/theme-trust.cjs" "$HOM/.zcode/zcode-token-usage-statusbar/theme-trust.cjs"
  cp "$ISO/trust/theme-trust.cjs" "$HOM/.zcode/cli/plugins/cache/$MKT/zcode-token-usage-statusbar/$VER/theme-trust.cjs"
  echo "[trust] loopback trust root -> runtime dir + plugin cache copy (origin 127.0.0.1:$ORIGINPORT, ca $ISO/tls/ca.pem; cold file — restart the instance to take effect)"
  ;;
origin)
  tr2_require_roots || exit 1
  REL="${2:?usage: tr2iso.sh origin <release-dir>}"
  if lsof -nP -iTCP:$ORIGINPORT -sTCP:LISTEN -t >/dev/null 2>&1; then echo "[origin] already on $ORIGINPORT"; exit 0; fi
  nohup python3 -B "$SCRATCH/serve_origin.py" --dir "$REL" --port $ORIGINPORT --tls "$ISO/tls" --log "$ISO/origin-requests.jsonl" > "$ISO/origin.log" 2>&1 &
  echo $! > "$ISO/origin.pid"
  /bin/sleep 0.6
  if curl -sf --cacert "$ISO/tls/ca.pem" "https://127.0.0.1:$ORIGINPORT/stable.json" >/dev/null; then
    echo "[origin] up on 127.0.0.1:$ORIGINPORT serving $REL (pid $(cat "$ISO/origin.pid"))"
  else echo "[origin] FAILED"; cat "$ISO/origin.log"; exit 1; fi
  ;;
originstop)
  tr2_require_roots || exit 1
  if [ -f "$ISO/origin.pid" ]; then kill "$(cat "$ISO/origin.pid")" 2>/dev/null || true; rm -f "$ISO/origin.pid"; fi
  pids=$(lsof -nP -iTCP:$ORIGINPORT -sTCP:LISTEN -t 2>/dev/null | sort -u)
  [ -n "${pids:-}" ] && { echo "$pids" | xargs kill 2>/dev/null || true; echo "[originstop] killed: $pids"; } || echo "[originstop] not running"
  ;;
release)
  tr2_require_roots || exit 1
  SEQ="${2:?usage: tr2iso.sh release <sequence>}"
  REL="$ISO/rel/release-$SEQ"
  mkdir -p "$REL"
  python3 -B "$WT/scripts/theme_pkg.py" build --root "$WT" --out "$ISO/rel/dist" --no-backfill
  python3 -B "$WT/scripts/theme_pkg.py" catalog --root "$WT" --build-dir "$ISO/rel/dist" --sequence "$SEQ" --out "$REL/stable.json"
  mkdir -p "$REL/objects" && cp "$ISO/rel/dist/objects/"* "$REL/objects/"
  echo "[release] built sequence $SEQ -> $REL"
  ;;
*)
  echo "usage: tr2iso.sh setup|sync|trust|origin|originstop|release|provider|fake|fakestop|launch|stop|status"; exit 2 ;;
esac
