"""Compile the native MiniMax target from the shared overlay and usage sources."""

import hashlib
import json
import math
import os
import re
import stat
import struct
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
PLUGIN_ID = "minimax-token-usage"
OUTPUT = ROOT / "dist" / PLUGIN_ID
MANIFEST = ".minimax-plugin/plugin.json"
BASIC_FILES = (
    MANIFEST, "icon.png", "hooks/hooks.json", "hooks/register.tsx",
    "hooks/band.ts", "hooks/panel.ts",
    "hooks/state.ts", "hooks/metrics.ts", "hooks/enhanced.ts", "hooks/register.test.tsx",
)
SHARED_RUNTIME = ("usage_stats.py", "token_pricing.py")
HOST_RUNTIME = ("minimax_mcp.py", "minimax_usage.py", "minimax_hover.py", "minimax_hover_card.py")
HOST_MODULES = ("enhanced.ts", "enhanced.test.tsx", "insights.ts", "utilities.ts", "performance.ts")
SHARED_EXPORTS = ("zuChartGroup", "zuChartColor", "zuChartNiceScale", "zuChartVisualState",
                  "zuUdExportColumns", "zuUdExportCsv", "zuUdExportJson")
SERVER = {
    "schemaVersion": 1,
    "mcpServers": {
        "minimax-usage": {
            "type": "stdio", "command": "python", "args": ["-B", "./minimax_mcp.py"],
        },
    },
}


def _json(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def _plain(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    if (stat.S_ISLNK(info.st_mode) or
            getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise ValueError(f"Link or junction not allowed: {path}")
    if stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
        return True
    if stat.S_ISDIR(info.st_mode):
        return True
    raise ValueError(f"Not a regular file or directory: {path}")


def _source(relative):
    path = ROOT
    for part in Path(relative).parts:
        path /= part
        _plain(path)
    return path.read_bytes()


LUCIDE_TAGS = {'path', 'circle', 'rect', 'line', 'polyline', 'ellipse'}
LUCIDE_ATTRS = {'d', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'x1', 'y1', 'x2', 'y2',
                'points', 'transform', 'fill'}
LUCIDE_KEY_RE = re.compile(r'^[a-z0-9]+(?:-[a-z0-9]+)*$')
LUCIDE_ATTR_TEXT_RE = re.compile(r'^[A-Za-z0-9 .,()\-+%#]*$')
LUCIDE_DANGER_TEXT_RE = re.compile(
    r'[<>\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|javascript\s*:|vbscript\s*:|data\s*:|https?://|//|href\s*=|on[a-z]+\s*=|url\s*\(',
    re.I)


def _project_icon_registry(name):
    registry = _source('src/overlay/05-project-icons-registry.js')
    prefix = f'var {name} = '.encode()
    lines = [line.strip() for line in registry.splitlines() if line.strip().startswith(prefix)]
    if len(lines) != 1:
        raise ValueError('MiniMax: project icon registry changed')
    try:
        values = json.loads(lines[0].split(b' = ', 1)[1].rstrip(b';'))
    except (ValueError, json.JSONDecodeError) as error:
        raise ValueError('MiniMax: invalid project icon registry') from error
    return values


def _validate_lucide_text(value, field, key):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f'MiniMax: invalid Lucide {field}: {key}')
    if LUCIDE_DANGER_TEXT_RE.search(value):
        raise ValueError(f'MiniMax: unsafe Lucide text: {key}')
    return value


def _validate_lucide_icons(values):
    if not isinstance(values, list) or len(values) != 193:
        raise ValueError('MiniMax: invalid Lucide icon registry count')
    keys = set()
    clean = []
    for icon in values:
        if not isinstance(icon, dict) or set(icon) != {'k', 'zh', 'en', 'kw', 'cat', 'el'}:
            raise ValueError('MiniMax: invalid Lucide icon entry')
        key = icon.get('k')
        if not isinstance(key, str) or not LUCIDE_KEY_RE.fullmatch(key) or key in keys:
            raise ValueError('MiniMax: invalid or duplicate Lucide icon key')
        keys.add(key)
        zh = _validate_lucide_text(icon.get('zh'), 'zh', key)
        en = _validate_lucide_text(icon.get('en'), 'en', key)
        _validate_lucide_text(icon.get('cat'), 'cat', key)
        kw = icon.get('kw')
        if not isinstance(kw, list):
            raise ValueError(f'MiniMax: invalid Lucide keywords: {key}')
        keywords = [_validate_lucide_text(item, 'keyword', key) for item in kw]
        elements = icon.get('el')
        if not isinstance(elements, list) or not elements:
            raise ValueError(f'MiniMax: invalid Lucide elements: {key}')
        clean_elements = []
        for element in elements:
            if not isinstance(element, dict) or element.get('t') not in LUCIDE_TAGS:
                raise ValueError(f'MiniMax: invalid Lucide element tag: {key}')
            clean_element = {'t': element['t']}
            for attr, value in element.items():
                if attr == 't':
                    continue
                if attr not in LUCIDE_ATTRS:
                    raise ValueError(f'MiniMax: unknown Lucide attribute: {key}')
                if isinstance(value, bool):
                    raise ValueError(f'MiniMax: invalid Lucide attribute value: {key}')
                if isinstance(value, (int, float)):
                    if not math.isfinite(value):
                        raise ValueError(f'MiniMax: invalid Lucide attribute value: {key}')
                    clean_element[attr] = value
                elif isinstance(value, str):
                    if not LUCIDE_ATTR_TEXT_RE.fullmatch(value):
                        raise ValueError(f'MiniMax: unsafe Lucide attribute value: {key}')
                    clean_element[attr] = value
                else:
                    raise ValueError(f'MiniMax: invalid Lucide attribute value: {key}')
            clean_elements.append(clean_element)
        clean.append({'k': key, 'zh': zh, 'en': en, 'kw': keywords, 'el': clean_elements})
    return clean


def _lucide_helper():
    return b'''const ZU_PROJECT_LUCIDE_MAP = new Map(projectLucideIcons.map(entry => [entry.k, entry]));
const ZU_PROJECT_LUCIDE_TAGS = new Set(['path', 'circle', 'rect', 'line', 'polyline', 'ellipse']);
const ZU_PROJECT_LUCIDE_ATTRS = new Set(['d', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'x1', 'y1', 'x2', 'y2', 'points', 'transform', 'fill']);
function zuProjectLucideEsc(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
export function projectLucideGlyphSource(value, size = 14, color = '#259eea') {
  if (typeof value !== 'string' || value.length > 64 || !/^lucide:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) return undefined;
  const entry = ZU_PROJECT_LUCIDE_MAP.get(value.slice(7));
  if (!entry || !Array.isArray(entry.el) || !entry.el.length) return undefined;
  const safeSize = typeof size === 'number' && Number.isInteger(size) && size > 0 && size <= 512 ? size : 14;
  const safeColor = typeof color === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(color) ? color : '#259eea';
  let body = '';
  for (const element of entry.el) {
    if (!element || typeof element !== 'object' || !ZU_PROJECT_LUCIDE_TAGS.has(element.t)) return undefined;
    let attrs = '';
    for (const key of Object.keys(element)) {
      if (key === 't') continue;
      if (!ZU_PROJECT_LUCIDE_ATTRS.has(key)) return undefined;
      let raw = element[key];
      if (typeof raw !== 'string' && (typeof raw !== 'number' || !Number.isFinite(raw))) return undefined;
      if (key === 'fill' && String(raw).toLowerCase() === 'current' + 'color') raw = safeColor;
      attrs += ' ' + key + '="' + zuProjectLucideEsc(String(raw)) + '"';
    }
    body += '<' + element.t + attrs + '/>';
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + safeSize + '" height="' + safeSize + '" viewBox="0 0 24 24" fill="none" stroke="' + safeColor + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
}
'''


def project_icons():
    # The native picker consumes the same curated bilingual names and keywords as ZCode.
    emoji_values = _project_icon_registry('ZU_PICO_EMOJI')
    if (not isinstance(emoji_values, list) or len(emoji_values) != 254 or
            not all(isinstance(icon, dict) and isinstance(icon.get('v'), str) and
                    isinstance(icon.get('kw'), list) for icon in emoji_values)):
        raise ValueError('MiniMax: invalid icon registry')
    icons = [[icon['v'], icon['zh'], icon['en'], ' '.join(icon['kw'])] for icon in emoji_values]
    lucide = _validate_lucide_icons(_project_icon_registry('ZU_PICO_LUCIDE'))
    return (b'export const projectIcons: string[][] = ' +
            json.dumps(icons, ensure_ascii=False, separators=(',', ':')).encode() + b';\n' +
            b'export const projectLucideIcons = ' +
            json.dumps(lucide, ensure_ascii=False, separators=(',', ':')).encode() + b';\n' +
            _lucide_helper())


def _rotator_archive():
    archive = json.loads(_source('docs/rotator-packs/extra-packs.json'))
    packs = archive.get('packs')
    if archive.get('format') != 1 or not isinstance(packs, list) or not packs:
        raise ValueError('MiniMax: original rotator archive changed')
    seen = {'coding'}
    for pack in packs:
        key = pack['id']
        if not isinstance(key, str) or not key or key in seen or not pack['phrases']:
            raise ValueError('MiniMax: duplicate or empty rotator pack')
        seen.add(key)
        for lang, phases in pack['phrases'].items():
            if lang not in ('zh', 'en') or not phases:
                raise ValueError('MiniMax: unexpected rotator language')
            for phase, items in phases.items():
                if (phase not in ('running', 'thinking', 'long') or not isinstance(items, list)
                        or not all(isinstance(line, str) or (isinstance(line, dict) and
                            isinstance(line.get('text'), str) and type(line.get('weight')) is int and
                            line['weight'] > 0) for line in items)):
                    raise ValueError('MiniMax: unexpected rotator phase')
    # The archive is data, never executable overlay code or a network download.
    compact = json.dumps(packs, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return b'export const rotatorPacks = [...ZU_ROTATOR_BUILTIN_PACKS, ...' + compact + b'];\n'


def _speed_tiers():
    speed = _source('src/overlay/02-store-bridge-and-speed-v2.js')
    start, end = b'  var TPS_BANDS = [', b'  function tpsBandText('
    if speed.count(start) != 1 or speed.count(end) != 1:
        raise ValueError('MiniMax: original speed tier table changed')
    fragment = speed[speed.index(start):speed.index(end)].split(b'  /*', 1)[0]
    if fragment.count(b'  function tpsBand(') != 1:
        raise ValueError('MiniMax: original speed tier lookup changed')
    return fragment + b'export { TPS_BANDS, tpsBand };\n'


def _resource_market_core():
    # Only read the pure calculations. Do not load a renderer, provider, credentials or transport.
    original = _source('src/overlay/00-boot-state-i18n.js')
    begin = original.index(b'  function sysVolPick(')
    stop = original.index(b'  var SYS_LEVEL_RANK', begin)
    pure = original[begin:stop].rsplit(b'  /*', 1)[0]
    types = _source('src/market/core/02-types.cjs')
    indicators = _source('src/market/core/05-indicators.cjs')
    numeric = types[types.index(b'function mktNum('):types.index(b'function mktRound(')]
    calc = indicators[indicators.index(b'function mktCalcSMA('):indicators.index(b'function mktCalcKDJ(')]
    names = ('sysSeverityOf', 'mktCalcSMA', 'mktCalcEMA', 'mktCalcMACD', 'mktCalcRSI', 'mktCalcBOLL')
    code = pure + b'\n' + numeric + b'\n' + calc
    if not all(code.count(f'function {name}('.encode()) == 1 for name in names):
        raise ValueError('MiniMax: resource or market source changed')
    return code + b'\nexport { ' + ', '.join(names).encode() + b' };\n'


def shared_ui():
    chart = _source("src/overlay/05-usage-chart-core.js")
    exports = _source("src/overlay/05-usage-detail-export.js")
    split_at = b"  function zuUdExportFilename("
    if exports.count(split_at) != 1:
        raise ValueError("Shared export module layout changed")
    code = chart + b"\n" + exports.partition(split_at)[0]
    phrases = _source('src/overlay/04-rotator-builtin-packs.js')
    if phrases.count(b'var ZU_ROTATOR_BUILTIN_PACKS = ') != 1:
        raise ValueError('MiniMax: original phrase pack changed')
    code += b'\n' + phrases + b'\nexport const codingPack = ZU_ROTATOR_BUILTIN_PACKS[0].phrases;\n' + project_icons()
    code += _rotator_archive() + _speed_tiers() + _resource_market_core()
    core = _source('src/overlay/05-pet-companion-core.js')
    begin, end = b'  function zuPc4DndActive(', b'  function zuPc4WorkWindow('
    if core.count(begin) != 1 or core.count(end) != 1 or core.index(begin) >= core.index(end):
        raise ValueError('MiniMax: original quiet hours core changed')
    code += b'\n' + core[core.index(begin):core.index(end)] + b'\nexport { zuPc4DndActive };\n'
    for name in SHARED_EXPORTS:
        if code.count(f"function {name}(".encode()) != 1:
            raise ValueError(f"Missing or duplicate shared export: {name}")
    return (b"// @ts-nocheck\n" + code + b"\nexport { " + ", ".join(SHARED_EXPORTS).encode() + b" };\n")


def desktop_entry(source):
    start = source.index(b"function queryLocal(")
    end = source.index(b"async function render(", start)
    entry = source[:start] + source[end:]
    slot = b"  const extra: RenderTree | undefined = undefined;"
    if entry.count(b"queryLocal(") != 7 or entry.count(slot) != 1:
        raise ValueError("MiniMax native entry changed. Check MCP calls and utility callbacks.")
    entry = entry.replace(b"queryLocal(", b"ctx.mcp.call('minimax-usage', 'usage_summary', ")
    entry = entry.replace(b"import { initialInspect, insightArgs, noBackend }", b"import { initialInspect, insightArgs }")
    entry = entry.replace(slot, _source("src/minimax/register-utilities.ts.inc").rstrip())
    return b"import { resourcePanel, marketPanel, parsePrices, startProbe } from './performance';\nimport { utilities } from './utilities';\n" + entry


def packages():
    basic = {name: _source(Path("plugins") / PLUGIN_ID / name) for name in BASIC_FILES}
    manifest = json.loads(basic[MANIFEST])
    if (not isinstance(manifest, dict) or manifest.get("name") != PLUGIN_ID
            or manifest.get("schemaVersion") != 1 or manifest.get("mcpServers") != []
            or manifest.get("hooks") != ["hooks/hooks.json"]
            or json.loads(basic["hooks/hooks.json"]) != {"modules": ["./register.tsx"]}):
        raise ValueError("Invalid basic manifest or hook entry point")
    if any(b"ctx.mcp" in data for name, data in basic.items() if name.startswith("hooks/")):
        raise ValueError("The basic package must not call MCP")

    enhanced = dict(basic)
    enhanced["hooks/register.tsx"] = desktop_entry(basic["hooks/register.tsx"])
    enhanced["hooks/shared.ts"] = shared_ui()
    # Build only the desktop target with the original project's optional phrase pack.
    metrics = enhanced['hooks/metrics.ts']
    marker = b'const coding = builtin;'
    packs = b'const bundledPacks: WorkPack[] = [];'
    tiers = b'export const speedBands: SpeedTier[] = [];'
    lookup = b'return speedBands.find(tier => rate >= tier.lo);'
    if any(metrics.count(key) != 1 for key in (marker, packs, tiers, lookup)):
        raise ValueError('MiniMax: work status source changed')
    metrics = metrics.replace(packs, b'const bundledPacks: WorkPack[] = rotatorPacks;')
    metrics = metrics.replace(tiers, b'export const speedBands: SpeedTier[] = TPS_BANDS;')
    metrics = metrics.replace(lookup, b'return tpsBand(rate) ?? undefined;')
    classifier = b'return blank; // system classifier'
    if metrics.count(classifier) != 1:
        raise ValueError('MiniMax: resource classifier changed')
    metrics = metrics.replace(classifier, b'return sysSeverityOf(settings, frame) as SystemLevels;')
    enhanced['hooks/metrics.ts'] = (b"import { codingPack, rotatorPacks, TPS_BANDS, tpsBand, sysSeverityOf } from './shared';\n" +
        metrics.replace(marker, b"const coding = codingPhrases(codingPack[lang], elapsed, prefs, snapshot);"))
    band = enhanced['hooks/band.ts']
    fallback = b'const quiet = hour >= 23 || hour < 6;'
    project_mark = (b"  const projectMark = prefs.showProjectIcon && snapshot.projectIcon && !prefs.hidden.includes('project') &&\n"
                    b"    Text({ key: 'project-mark', size: 'sm', weight: 'semibold', tone: 'accent', children: snapshot.projectIcon });")
    project_lucide = (b"  const projectGlyph = prefs.showProjectIcon && snapshot.projectIcon && !prefs.hidden.includes('project')\n"
                      b"    ? projectLucideGlyphSource(snapshot.projectIcon, 14, '#259eea') : undefined;\n"
                      b"  const projectLabel = typeof snapshot.projectIcon === 'string' && /^lucide:/i.test(snapshot.projectIcon) ? '' : snapshot.projectIcon;\n"
                      b"  const projectMark = prefs.showProjectIcon && snapshot.projectIcon && !prefs.hidden.includes('project') &&\n"
                      b"    (projectGlyph\n"
                      b"      ? Svg({ key: 'project-mark', width: 14, height: 14, alt: zh ? '" + '项目图标'.encode() +
                      b"' : 'Project icon', source: projectGlyph })\n"
                      b"      : projectLabel && Text({ key: 'project-mark', size: 'sm', weight: 'semibold', tone: 'accent', children: projectLabel }));")
    if band.count(fallback) != 1 or band.count(project_mark) != 1:
        raise ValueError('MiniMax: pal quiet hours or project mark changed')
    band = band.replace(project_mark, project_lucide)
    enhanced['hooks/band.ts'] = (b"import { projectLucideGlyphSource, zuPc4DndActive } from './shared';\n" +
        band.replace(fallback, b"const quiet = zuPc4DndActive(now, { enabled: true, start: '23:00', end: '06:00' });"))
    for name in HOST_MODULES:
        enhanced["hooks/" + name] = _source("src/minimax/" + name)
    for name in (*SHARED_RUNTIME, *HOST_RUNTIME):
        enhanced[name] = _source(name)
    enhanced["usage.mcp.json"] = _json(SERVER)
    enhanced[MANIFEST] = _json({**manifest, "mcpServers": ["usage.mcp.json"]})
    return {"basic": basic, "enhanced": enhanced}


def _inspect(folder, files):
    """Reject unknown entries in either package before writing anything."""
    if not _plain(folder):
        return set()
    directories = {str(Path(name).parent) for name in files}
    found = set()
    pending = [folder]
    while pending:
        for path in pending.pop().iterdir():
            _plain(path)
            name = path.relative_to(folder).as_posix()
            if name in directories and path.is_dir():
                pending.append(path)
            elif name in files and path.is_file():
                found.add(name)
            else:
                raise ValueError(f"Unexpected package entry, left untouched: {path}")
    if found:
        manifest = json.loads((folder / MANIFEST).read_bytes()) if MANIFEST in found else None
        if not isinstance(manifest, dict) or manifest.get("name") != PLUGIN_ID:
            raise ValueError(f"Unrecognized output directory, left untouched: {folder}")
    return found


def sync(output_dir, check=False):
    output = Path(os.path.abspath(output_dir))
    for directory in reversed([output, *output.parents]):
        _plain(directory)
    pending = []
    for variant, files in packages().items():
        folder = output / variant
        found = _inspect(folder, files)
        for name, expected in files.items():
            path = folder / name
            if name not in found or path.read_bytes() != expected:
                pending.append((path, expected))
    if check and pending:
        for path, _ in pending:
            print(f"Missing or out of date: {path}", file=sys.stderr)
        return 1
    for path, data in pending:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    print(f"MiniMax Code basic + enhanced: {output} ({len(pending)} files updated)")
    return 0


def digest(files):
    tree = hashlib.sha256(b"MINIMAX-PLUGIN-CONTENT-DIGEST\0" + struct.pack(">II", 1, len(files)))
    for name, data in sorted(files.items()):
        encoded = name.encode("utf-8")
        tree.update(b"F" + struct.pack(">I", len(encoded)) + encoded + struct.pack(">Q", len(data)) + data)
    return "sha256-tree-v1:" + tree.hexdigest()


def _inventory(folder, expected):
    for directory in reversed([folder, *folder.parents]):
        _plain(directory)
    paths = _inspect(folder, expected)
    return {name: (folder / name).read_bytes() for name in sorted(paths)}


def _verify(folder, expected):
    current = _inventory(folder, expected)
    drift = [name for name in expected if current.get(name) != expected[name]]
    if drift:
        raise ValueError(f"Missing or out of date under {folder}: {', '.join(drift)}")
    print(f"{folder}: {len(expected)} files verified, {digest(current)}")


def _write(folder, expected):
    current = _inventory(folder, expected)
    for name, data in expected.items():
        if current.get(name) != data:
            path = folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
    _verify(folder, expected)


def build(check_only=False):
    files = packages()["enhanced"]
    if check_only:
        _verify(OUTPUT, files)
    else:
        _write(OUTPUT, files)
    return 0


def install(check_only=False):
    expected = packages()["enhanced"]
    _verify(OUTPUT, expected)
    home = Path.home() / ".minimax"
    destination = home / "plugins" / PLUGIN_ID
    original = _inventory(destination, expected)
    if check_only or original == expected:
        _verify(destination, expected)
        return 0
    if not home.is_dir() or not destination.parent.is_dir():
        raise ValueError("MiniMax Code local plugins directory missing")
    if destination.exists() and not original:
        raise ValueError(f"Cannot identify existing plugin: {destination}")
    if original:
        old = json.loads(original[MANIFEST])
        if (old.get("schemaVersion") != 1 or old.get("hooks") != ["hooks/hooks.json"] or
                old.get("mcpServers") not in ([], ["usage.mcp.json"]) or
                not {"hooks/hooks.json", "hooks/register.tsx", "hooks/state.ts"} <= set(original)):
            raise ValueError(f"Unexpected plugin layout: {destination}")
        print(f"Current {old.get('version')}: {digest(original)}")
    workspace = Path(tempfile.mkdtemp(prefix=PLUGIN_ID + "-upgrade-", dir=home))
    stage = workspace / "validated"
    backup = workspace / "backup"
    _write(stage, expected)
    if original:
        _write(backup, original)
        print(f"Backup: {backup}")
    if original != _inventory(destination, expected):
        raise RuntimeError("Installed files changed during verification, upgrade cancelled")
    previous = workspace / "previous"
    if original:
        destination.rename(previous)
    try:
        if original:
            _verify(previous, original)
        stage.rename(destination)
        _verify(destination, expected)
    except BaseException:
        if not stage.exists() and destination.is_dir():
            destination.rename(workspace / "failed")
        if previous.exists() and not destination.exists():
            previous.rename(destination)
            _verify(destination, original)
        raise
    return 0
