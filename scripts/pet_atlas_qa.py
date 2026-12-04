# -*- coding: utf-8 -*-
"""pet_atlas_qa.py — 宠物图集包只读 QA（开发依赖，仅开发/验收用；用户运行不需要）。

用法：
    python3 -I scripts/pet_atlas_qa.py <path> [path2] [--json OUT] [--pil-path DIR]

<path> 是本地宠物包：ZIP、目录、pet.json 或图集文件（spritesheet.webp/.png）。
给两个 path 时额外比较两包前 9 行（1536x1872 带）是否逐像素一致（V1/V2 共存契约）。

WebP/PNG 解码依赖 Pillow：仅开发/验收环境需要，缺 Pillow 时经 --pil-path 指定
site-packages 目录，或安装 Pillow；都没有则明确报错退出（exit 2），不会崩溃。
被测目录只读；--json 输出写到指定路径，否则写 stdout（stdout 上只有 JSON，诊断在 stderr）。

退出码：0 = 无 error；1 = 有 error（见 JSON errors）；2 = 用法错误或缺 Pillow。
"""
import argparse
import hashlib
import io
import json
import re
import stat
import sys
import zipfile
from pathlib import Path

COLS, CW, CH = 8, 192, 208
ROWS_STD = [6, 8, 8, 4, 5, 8, 6, 6, 6]          # rows 0..8
ACTIONS = ["idle", "running-right", "running-left", "waving",
           "jumping", "failed", "waiting", "running", "review"]
SIZE_V1 = (1536, 1872)
SIZE_V2 = (1536, 2288)
ALPHA_SOLID = 8                                  # alpha>=8 计为不透明
MANIFEST_KEYS = {"id", "displayName", "description", "spritesheetPath", "spriteVersionNumber"}
ATLAS_NAMES = ("spritesheet.webp", "spritesheet.png")
MANIFEST_NAME = "pet.json"
MAX_FILES = 128
MAX_TOTAL_BYTES = 32 * 1024 * 1024
MAX_ENTRY_BYTES = 16 * 1024 * 1024
MAX_JSON_BYTES = 64 * 1024
ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}\Z")
# Windows 保留名（不含扩展名部分）
RESERVED_RE = re.compile(r"(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?\Z", re.I)
COMPRESS_NAMES = {0: "stored", 8: "deflate"}


def _die(msg, code=2):
    sys.stderr.buffer.write(("pet_atlas_qa: %s\n" % msg).encode("utf-8", "replace"))
    sys.stderr.buffer.flush()
    sys.exit(code)


def _require_pillow(extra_path):
    """确保可解码 WebP/PNG；失败给明确错误（开发依赖），不抛 traceback。"""
    try:
        import PIL  # noqa: F401
        from PIL import Image  # noqa: F401
        return
    except ImportError:
        pass
    if extra_path:
        if extra_path not in sys.path:
            sys.path.insert(0, extra_path)
        try:
            import PIL  # noqa: F401
            from PIL import Image  # noqa: F401
            return
        except ImportError:
            pass
    _die("Pillow is required to decode WebP/PNG atlases "
         "(development dependency only; end users do not need it). "
         "Install Pillow or pass --pil-path <site-packages dir>.")


def _sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()


def _magic(b):
    if len(b) >= 12 and b[0:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "WEBP"
    if b[0:8] == b"\x89PNG\r\n\x1a\n":
        return "PNG"
    return None


def _png_actl_frames(b):
    """APNG 检测：返回 acTL 声称的 num_frames（PNG 且有 acTL 时），否则 None。"""
    if _magic(b) != "PNG":
        return None
    pos, frames = 8, None
    while pos + 8 <= len(b):
        length = int.from_bytes(b[pos:pos + 4], "big")
        ctype = b[pos + 4:pos + 8]
        if ctype == b"acTL" and length >= 8:
            frames = int.from_bytes(b[pos + 8:pos + 12], "big")
            break
        if ctype == b"IDAT":
            break  # acTL 必须在 IDAT 之前才算有效 APNG 头
        pos += 12 + length
    return frames


def _parse_manifest(raw):
    """解析 manifest，重复键视为错误；返回 (fields|None, dup_keys, parse_error)。"""
    def _hook(pairs):
        seen, d, dups = set(), {}, []
        for k, v in pairs:
            if k in seen:
                dups.append(k)
            seen.add(k)
            d[k] = v
        return d
    try:
        fields = json.loads(raw.decode("utf-8"), object_pairs_hook=_hook)
    except (ValueError, UnicodeDecodeError) as exc:
        return None, [], "manifest_parse_error: %s" % exc
    if not isinstance(fields, dict):
        return None, [], "manifest_not_object"
    return fields, [], None


def _manifest_report(raw, derived_version):
    rep = {"bytes": len(raw), "declaredVersion": None, "derivedVersion": derived_version,
           "fields": None, "extraKeys": [], "missingKeys": [], "errors": [], "warnings": []}
    fields, dups, err = _parse_manifest(raw)
    if err:
        rep["errors"].append(err)
        return rep
    if dups:
        rep["errors"].append("manifest_duplicate_keys: %s" % ",".join(sorted(dups)))
    rep["fields"] = fields
    rep["extraKeys"] = sorted(set(fields) - MANIFEST_KEYS)
    if rep["extraKeys"]:
        rep["errors"].append("manifest_extra_keys: %s" % ",".join(rep["extraKeys"]))
    missing = sorted(MANIFEST_KEYS - {"spriteVersionNumber"} - set(fields))
    if missing:
        rep["errors"].append("manifest_missing_keys: %s" % ",".join(missing))
    pet_id = fields.get("id")
    if not isinstance(pet_id, str) or not ID_RE.match(pet_id):
        rep["errors"].append("manifest_invalid_id")
    name = fields.get("displayName")
    if not isinstance(name, str) or not name.strip() or len(name) > 120 \
            or any(ord(c) < 32 for c in name):
        rep["errors"].append("manifest_invalid_displayName")
    declared = fields.get("spriteVersionNumber", 1)
    rep["declaredVersion"] = declared if isinstance(declared, int) else None
    if declared != 1 and declared != 2:
        rep["errors"].append("manifest_bad_version: %r" % (declared,))
    elif derived_version is not None and declared != derived_version:
        rep["errors"].append("version_mismatch: declared %r, atlas height implies %d"
                             % (declared, derived_version))
    return rep


def _analyze_atlas(raw, name, derived_hint=None):
    from PIL import Image
    rep = {"name": name, "magic": _magic(raw), "bytes": len(raw), "sha256": _sha256_bytes(raw),
           "declaredPngFrames": _png_actl_frames(raw),
           "format": None, "animated": None, "mode": None, "size": None,
           "cols": None, "rows": None, "derivedVersion": derived_hint,
           "usedCount": None, "expectedUsed": None, "alphaBand1to7Px": None,
           "clippedCells": [], "emptyUsedCells": [], "unusedNonEmpty": [],
           "actions": {}, "anchor": None, "errors": [], "warnings": []}
    if rep["magic"] is None:
        rep["errors"].append("atlas_bad_magic: not a WEBP/PNG file")
        return rep
    if name.endswith(".webp") and rep["magic"] != "WEBP":
        rep["warnings"].append("atlas_extension_magic_mismatch: %s content is %s" % (name, rep["magic"]))
    try:
        with Image.open(io.BytesIO(raw)) as im:
            im.load()
            rep["format"] = im.format
            rep["animated"] = bool(getattr(im, "is_animated", False))
            rep["mode"] = im.mode
            rep["size"] = list(im.size)
            rgba = im.convert("RGBA")
    except Exception as exc:  # 解码失败：明确报错而非崩溃
        rep["errors"].append("atlas_decode_failed: %s: %s" % (type(exc).__name__, exc))
        return rep
    png_frames = rep["declaredPngFrames"] if isinstance(rep["declaredPngFrames"], int) else 1
    if rep["animated"] or png_frames > 1:
        rep["errors"].append("atlas_is_animated: static atlas required")
    if rep["mode"] != "RGBA":
        rep["warnings"].append("atlas_mode_not_rgba: %s" % rep["mode"])
    if tuple(rep["size"]) not in (SIZE_V1, SIZE_V2):
        rep["errors"].append("atlas_unsupported_size: %s (need 1536x1872 or 1536x2288)" % rep["size"])
        return rep
    version = 1 if tuple(rep["size"]) == SIZE_V1 else 2
    rep["derivedVersion"] = version
    counts = ROWS_STD + ([8, 8] if version == 2 else [])
    max_rows = len(counts)
    rep["cols"], rep["rows"] = COLS, max_rows
    rep["expectedUsed"] = sum(counts)
    alpha = rgba.getchannel("A")
    hist = alpha.histogram()
    rep["alphaBand1to7Px"] = sum(hist[1:ALPHA_SOLID])
    bbox_cache = {}
    for row in range(max_rows):
        for col in range(COLS):
            box = (col * CW, row * CH, (col + 1) * CW, (row + 1) * CH)
            ac = alpha.crop(box)
            h = ac.histogram()
            bb = ac.getbbox()
            bbox_cache[(row, col)] = {"bbox": list(bb) if bb else None,
                                      "opaquePx": sum(h[1:]), "solidPx": sum(h[ALPHA_SOLID:])}
    used = 0
    for row in range(max_rows):
        for col in range(COLS):
            cell = bbox_cache[(row, col)]
            entry = {"row": row, "col": col, **cell}
            if col < counts[row]:
                used += 1
                if cell["bbox"] is None:
                    rep["emptyUsedCells"].append(entry)
                else:
                    x0, y0, x1, y1 = cell["bbox"]
                    touch = [s for s, v in zip(("left", "top", "right", "bottom"),
                                               (x0 == 0, y0 == 0, x1 == CW, y1 == CH)) if v]
                    if touch:
                        entry["touches"] = touch
                        rep["clippedCells"].append(entry)
            elif cell["opaquePx"]:
                tolerated = version == 2 and row == 0 and col == 6
                entry["tolerated"] = tolerated
                entry["solidPx"] = cell["solidPx"]
                rep["unusedNonEmpty"].append(entry)
                if tolerated:
                    rep["warnings"].append("unused_row0col6_nonempty: tolerated extension, never played")
    rep["usedCount"] = used
    if rep["emptyUsedCells"]:
        rep["errors"].append("empty_used_cells: %d" % len(rep["emptyUsedCells"]))
    if rep["clippedCells"]:
        rep["errors"].append("clipped_used_cells: %d" % len(rep["clippedCells"]))
    hard_unused = [e for e in rep["unusedNonEmpty"] if not e["tolerated"]]
    if hard_unused:
        rep["errors"].append("nonempty_unused_cells: %d" % len(hard_unused))
    # 动作包围盒 + 脚底锚点（标准 9 行）
    bottoms, centers = [], []
    for row, act in enumerate(ACTIONS):
        bl, bs = [], []
        for col in range(counts[row]):
            bb = bbox_cache[(row, col)]["bbox"]
            if bb is None:
                continue
            x0, y0, x1, y1 = bb
            bl.append(y1)
            bs.append(bb)
            centers.append((x0 + x1) / 2.0)
            bottoms.append(y1)
        if bs:
            xs0 = min(b[0] for b in bs); ys0 = min(b[1] for b in bs)
            xs1 = max(b[2] for b in bs); ys1 = max(b[3] for b in bs)
            rep["actions"][act] = {"row": row, "frames": counts[row], "unionBbox": [xs0, ys0, xs1, ys1],
                                   "bottomMin": min(bl), "bottomMax": max(bl)}
    if bottoms:
        from collections import Counter
        mode_y1, mode_n = Counter(bottoms).most_common(1)[0]
        rep["anchor"] = {"bottomModeY1": mode_y1, "bottomModeCount": mode_n,
                         "bottomMin": min(bottoms), "bottomMax": max(bottoms),
                         "maxBottomDeviationPx": max(bottoms) - min(bottoms),
                         "centerMeanX": round(sum(centers) / len(centers), 1),
                         "framesMeasured": len(bottoms)}
    return rep


def _suspect_entry(name):
    """返回条目名的可疑原因列表（zip-slip / 绝对路径 / 反斜杠 / 保留名）。"""
    issues = []
    if name.startswith("/") or "\\" in name or re.match(r"[A-Za-z]:", name):
        issues.append("absolute_or_backslash")
    parts = name.split("/")
    if ".." in parts:
        issues.append("path_traversal")
    leaf = parts[-1]
    stem = leaf.split(".")[0] if "." in leaf else leaf
    if leaf and RESERVED_RE.match(stem):
        issues.append("windows_reserved_name")
    return issues


def _zip_report(zf):
    rep = {"entries": [], "fileCount": len(zf.infolist()),
           "totalUncompressedBytes": 0, "crcErrors": [], "duplicateNames": [],
           "caseCollisions": [], "suspectEntries": [], "encryptedEntries": [],
           "symlinkEntries": [], "dirEntries": [], "overRatioEntries": [],
           "manifestName": None, "atlasName": None, "limitsOk": True,
           "errors": [], "warnings": []}
    seen_names, seen_case = {}, {}
    total = 0
    for info in zf.infolist():
        ent = {"name": info.filename, "isDir": info.is_dir(),
               "compressType": COMPRESS_NAMES.get(info.compress_type, info.compress_type),
               "fileSize": info.file_size, "compressSize": info.compress_size,
               "crcOk": None, "bytes": None, "sha256": None}
        rep["totalUncompressedBytes"] += info.file_size
        if info.is_dir():
            rep["dirEntries"].append(info.filename)
            rep["entries"].append(ent)
            continue
        mode = info.external_attr >> 16
        if stat.S_IFMT(mode) == stat.S_IFLNK:
            ent["symlink"] = True
            rep["symlinkEntries"].append(info.filename)
        if info.flag_bits & 0x1:
            ent["encrypted"] = True
            rep["encryptedEntries"].append(info.filename)
        issues = _suspect_entry(info.filename)
        if issues:
            ent["suspect"] = issues
            rep["suspectEntries"].append({"name": info.filename, "issues": issues})
        key = info.filename.casefold()
        if info.filename in seen_names:
            rep["duplicateNames"].append(info.filename)
        seen_names[info.filename] = True
        if key in seen_case and seen_case[key] != info.filename:
            rep["caseCollisions"].append(info.filename)
        seen_case[key] = info.filename
        if info.file_size > MAX_ENTRY_BYTES:
            rep["errors"].append("entry_too_large: %s (%d bytes)" % (info.filename, info.file_size))
        if info.compress_size > 0 and info.file_size // info.compress_size > 500:
            ent["overRatio"] = True
            rep["overRatioEntries"].append(info.filename)
        try:
            data = zf.read(info)
            ent["crcOk"] = True
            ent["bytes"] = len(data)
            ent["sha256"] = _sha256_bytes(data)
        except NotImplementedError as exc:
            ent["crcOk"] = None
            rep["errors"].append("entry_unreadable: %s: %s" % (info.filename, exc))
        except (zipfile.BadZipFile, RuntimeError, OSError) as exc:
            ent["crcOk"] = False
            rep["crcErrors"].append({"name": info.filename, "error": str(exc)})
            rep["errors"].append("entry_crc_or_read_error: %s: %s" % (info.filename, exc))
        rep["entries"].append(ent)
    total = rep["totalUncompressedBytes"]
    if rep["fileCount"] > MAX_FILES:
        rep["errors"].append("too_many_entries: %d > %d" % (rep["fileCount"], MAX_FILES))
        rep["limitsOk"] = False
    if total > MAX_TOTAL_BYTES:
        rep["errors"].append("uncompressed_total_too_large: %d > %d" % (total, MAX_TOTAL_BYTES))
        rep["limitsOk"] = False
    if rep["duplicateNames"]:
        rep["errors"].append("duplicate_entry_names")
    if rep["caseCollisions"]:
        rep["errors"].append("casefold_entry_collisions")
    if rep["suspectEntries"]:
        rep["errors"].append("suspect_entry_names")
    if rep["symlinkEntries"]:
        rep["errors"].append("symlink_entries")
    if rep["encryptedEntries"]:
        rep["errors"].append("encrypted_entries")
    if rep["dirEntries"]:
        rep["warnings"].append("directory_entries_present: %d" % len(rep["dirEntries"]))
    if rep["overRatioEntries"]:
        rep["warnings"].append("high_compression_ratio_entries: %d" % len(rep["overRatioEntries"]))
    return rep


def _pick_zip_members(zf, ziprep):
    """严格两文件包：恰好一个 manifest + 一个图集；多余成员由上层条目报告承担。"""
    members = {}
    for info in zf.infolist():
        if info.is_dir():
            continue
        base = info.filename.rsplit("/", 1)[-1]
        if base == MANIFEST_NAME and members.get("manifest") is None:
            members["manifest"] = info
        elif base in ATLAS_NAMES and members.get("atlas") is None:
            members["atlas"] = info
    if members.get("manifest") is None:
        ziprep["errors"].append("missing_manifest_member")
    if members.get("atlas") is None:
        ziprep["errors"].append("missing_atlas_member")
    return members


def inspect_path(path):
    rep = {"path": str(path), "kind": None, "manifest": None, "atlas": None,
           "zip": None, "errors": [], "warnings": []}
    p = Path(path)
    if not p.exists():
        rep["errors"].append("path_not_found")
        return rep
    if p.suffix.lower() == ".zip" or (p.is_file() and zipfile.is_zipfile(str(p))):
        rep["kind"] = "zip"
        try:
            with zipfile.ZipFile(str(p)) as zf:
                zrep = _zip_report(zf)
                rep["zip"] = zrep
                members = _pick_zip_members(zf, zrep)
                m_info, a_info = members.get("manifest"), members.get("atlas")
                m_raw = zf.read(m_info) if m_info is not None and not m_info.flag_bits & 0x1 else None
                if m_raw is not None and len(m_raw) > MAX_JSON_BYTES:
                    zrep["errors"].append("manifest_too_large: %d" % len(m_raw))
                    m_raw = None
                a_raw = zf.read(a_info) if a_info is not None and not a_info.flag_bits & 0x1 else None
                rep["errors"].extend(zrep["errors"])
                rep["warnings"].extend(zrep["warnings"])
        except zipfile.BadZipFile as exc:
            rep["errors"].append("zip_open_failed: %s" % exc)
            return rep
        if a_raw is not None:
            name = a_info.filename.rsplit("/", 1)[-1]
            rep["atlas"] = _analyze_atlas(a_raw, name)
            rep["_atlasRaw"] = a_raw
            rep["errors"].extend(rep["atlas"]["errors"])
            rep["warnings"].extend(rep["atlas"]["warnings"])
        if m_raw is not None and rep["atlas"] is not None:
            rep["manifest"] = _manifest_report(m_raw, rep["atlas"]["derivedVersion"])
            rep["errors"].extend(rep["manifest"]["errors"])
            rep["warnings"].extend(rep["manifest"]["warnings"])
            declared_path = rep["manifest"]["fields"].get("spritesheetPath")
            if isinstance(declared_path, str) and declared_path != name:
                rep["errors"].append("spritesheetPath_mismatch: %r vs actual %r" % (declared_path, name))
        elif m_raw is not None:
            rep["manifest"] = _manifest_report(m_raw, None)
            rep["errors"].extend(rep["manifest"]["errors"])
        return rep
    # 目录 / pet.json / 图集单文件 → 定位一对 manifest+atlas
    rep["kind"] = "dir"
    d = p if p.is_dir() else p.parent
    if p.is_file() and p.name not in (MANIFEST_NAME,) + ATLAS_NAMES:
        rep["errors"].append("unrecognized_file: %s" % p.name)
        return rep
    m_file = d / MANIFEST_NAME
    a_file = None
    for cand in ATLAS_NAMES:
        if (d / cand).exists():
            a_file = d / cand
            break
    if not m_file.exists():
        rep["errors"].append("missing_manifest_file: %s" % m_file)
    if a_file is None:
        rep["errors"].append("missing_atlas_file: expected spritesheet.webp or spritesheet.png in %s" % d)
    if m_file.exists() and a_file is not None:
        m_raw = m_file.read_bytes()
        a_raw = a_file.read_bytes()
        if len(m_raw) > MAX_JSON_BYTES:
            rep["errors"].append("manifest_too_large: %d" % len(m_raw))
        else:
            rep["atlas"] = _analyze_atlas(a_raw, a_file.name)
            rep["_atlasRaw"] = a_raw
            rep["errors"].extend(rep["atlas"]["errors"])
            rep["warnings"].extend(rep["atlas"]["warnings"])
            rep["manifest"] = _manifest_report(m_raw, rep["atlas"]["derivedVersion"])
            rep["errors"].extend(rep["manifest"]["errors"])
            rep["warnings"].extend(rep["manifest"]["warnings"])
            declared_path = rep["manifest"]["fields"].get("spritesheetPath")
            if isinstance(declared_path, str) and declared_path != a_file.name:
                rep["errors"].append("spritesheetPath_mismatch: %r vs actual %r" % (declared_path, a_file.name))
    return rep


def _compare_first9(rep_a, rep_b):
    """两包前 9 行（1536x1872 带）RGBA 逐像素比较；V1/V2 或 V2/V2 组合均可。"""
    out = {"inputs": [rep_a["path"], rep_b["path"]], "first9RowsIdentical": None,
          "bytesA": None, "bytesB": None, "error": None}
    ra, rb = rep_a.get("atlas"), rep_b.get("atlas")
    raw_a, raw_b = rep_a.get("_atlasRaw"), rep_b.get("_atlasRaw")
    if not ra or not rb or raw_a is None or raw_b is None:
        out["error"] = "atlas_decode_failed_on_input"
        return out
    ok_a = ra["size"][0] == 1536 and ra["size"][1] >= 1872
    ok_b = rb["size"][0] == 1536 and rb["size"][1] >= 1872
    if not (ok_a and ok_b):
        out["error"] = "pair_requires_atlases_at_least_1536x1872"
        return out
    try:
        from PIL import Image
        import io as _io

        def band(raw):
            with Image.open(_io.BytesIO(raw)) as im:
                im.load()
                return im.convert("RGBA").crop((0, 0, 1536, 1872)).tobytes()
        ba = band(raw_a)
        bb = band(raw_b)
        out["bytesA"], out["bytesB"] = len(ba), len(bb)
        out["first9RowsIdentical"] = ba == bb
    except Exception as exc:
        out["error"] = "band_compare_failed: %s: %s" % (type(exc).__name__, exc)
    return out


# ------------------------------------------------------------- 扩展 sidecar QA（--ext）
# 规格 specs/smart-pet-animations.md §5：受信内置动画扩展的逐帧只读 QA。
# 与 Node 校验器（src/pet/14-anim-ext.cjs）互为复核：这里用 Pillow 真实解码做
# 空白帧 / 相邻重复 / 裁切 / 身份漂移 / 预算的独立判定，防单点校验。
EXT_ACTION_ID_RE = re.compile(r"[a-z][a-z0-9-]{0,31}\Z")
EXT_ASSET_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:png|webp)\Z")
EXT_PETKEY_RE = re.compile(
    r"(?:native:[a-z][0-2]?|(?:acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})\Z")
EXT_STD_ROWS = {"idle", "running", "running-left", "running-right", "waving",
                "jumping", "failed", "waiting", "review"}
EXT_MAX_ACTIONS = 64
EXT_MAX_FRAMES_PER_ACTION = 32
EXT_MAX_TOTAL_FRAMES = 512
EXT_MIN_FRAME_MS, EXT_MAX_FRAME_MS = 40, 2000
EXT_MAX_DECODE_BYTES = 32 * 1024 * 1024
EXT_IDENTITY_MIN_SHARE = 0.34
EXT_SIDE_TOP_KEYS = {"schemaVersion", "petKey", "requirePackage", "atlas", "actions", "animations"}
EXT_ANIM_KEYS = {"sleep", "balance", "events", "click", "impact", "whisper", "weather"}
EXT_EVENT_KEYS = {"thinking", "typing", "building", "compacting", "subagent", "result",
                  "waiting", "success", "error"}
HEX64_RE = re.compile(r"[0-9a-f]{64}\Z")


def _ext_bad_int(v, lo, hi):
    return not isinstance(v, int) or isinstance(v, bool) or v < lo or v > hi


def inspect_ext(sidecar_path, pinned_sha=None):
    """扩展 sidecar + 同目录扩展图集的只读 QA 报告（errors 非空 = exit 1）。"""
    rep = {"path": str(sidecar_path), "sidecarSha256": None, "petKey": None,
           "schemaVersion": None, "atlas": None, "actions": {}, "sleep": None,
           "balance": None, "events": None, "totals": None, "errors": [], "warnings": []}
    p = Path(sidecar_path)
    if not p.is_file():
        rep["errors"].append("ext_sidecar_not_found: %s" % p)
        return rep
    raw = p.read_bytes()
    rep["sidecarSha256"] = _sha256_bytes(raw)
    if pinned_sha is not None:
        if not isinstance(pinned_sha, str) or not HEX64_RE.match(pinned_sha):
            rep["errors"].append("ext_pin_sha_malformed")
        elif pinned_sha != rep["sidecarSha256"]:
            rep["errors"].append("ext_sidecar_sha_mismatch: pinned %s actual %s"
                                 % (pinned_sha, rep["sidecarSha256"]))
    fields, dups, err = _parse_manifest(raw)
    if err:
        rep["errors"].append("ext_sidecar_parse_error: %s" % err)
        return rep
    if dups:
        rep["errors"].append("ext_sidecar_duplicate_keys: %s" % ",".join(sorted(dups)))
        return rep
    if not isinstance(fields, dict):
        rep["errors"].append("ext_sidecar_not_object")
        return rep
    bad_keys = sorted(set(fields) - EXT_SIDE_TOP_KEYS)
    if bad_keys:
        rep["errors"].append("ext_sidecar_extra_keys: %s" % ",".join(bad_keys))
    if fields.get("schemaVersion") != 1 or isinstance(fields.get("schemaVersion"), bool):
        rep["errors"].append("ext_bad_schema_version: %r" % (fields.get("schemaVersion"),))
        return rep
    rep["schemaVersion"] = 1
    pet_key = fields.get("petKey")
    if not isinstance(pet_key, str) or not EXT_PETKEY_RE.match(pet_key):
        rep["errors"].append("ext_bad_pet_key: %r" % (pet_key,))
        return rep
    rep["petKey"] = pet_key
    req = fields.get("requirePackage")
    if not isinstance(req, dict) or not HEX64_RE.match(str(req.get("sha256"))):
        rep["errors"].append("ext_bad_require_package")
    atlas = fields.get("atlas")
    if not isinstance(atlas, dict):
        rep["errors"].append("ext_bad_atlas")
        return rep
    for key in ("sha256",):
        if not HEX64_RE.match(str(atlas.get(key))):
            rep["errors"].append("ext_bad_atlas: %s" % key)
    for key in ("width", "height", "cellWidth", "cellHeight", "cols", "rows"):
        if _ext_bad_int(atlas.get(key), 1, 100000):
            rep["errors"].append("ext_bad_atlas: %s" % key)
    apath = atlas.get("path")
    if not isinstance(apath, str) or not EXT_ASSET_RE.match(apath):
        rep["errors"].append("ext_bad_asset_path: %r" % (apath,))
        return rep
    if rep["errors"]:
        return rep
    cols, rows = atlas["cols"], atlas["rows"]
    cw, ch = atlas["cellWidth"], atlas["cellHeight"]
    if cols * cw != atlas["width"] or rows * ch != atlas["height"]:
        rep["errors"].append("ext_bad_atlas: geometry mismatch")
        return rep
    if atlas["width"] * atlas["height"] * 4 > EXT_MAX_DECODE_BYTES:
        rep["errors"].append("ext_budget_exceeded: decoded %d bytes"
                             % (atlas["width"] * atlas["height"] * 4))
    a_file = p.parent / apath
    if not a_file.is_file():
        rep["errors"].append("ext_atlas_not_found: %s" % a_file)
        return rep
    a_raw = a_file.read_bytes()
    if _sha256_bytes(a_raw) != atlas["sha256"]:
        rep["errors"].append("ext_atlas_sha_mismatch: declared %s actual %s"
                             % (atlas["sha256"], _sha256_bytes(a_raw)))
    actions = fields.get("actions")
    if not isinstance(actions, dict) or not actions:
        rep["errors"].append("ext_bad_actions: empty or missing")
        return rep
    if len(actions) > EXT_MAX_ACTIONS:
        rep["errors"].append("ext_bad_actions: %d > %d" % (len(actions), EXT_MAX_ACTIONS))
    std_hit = sorted(set(actions) & EXT_STD_ROWS)
    if std_hit:
        rep["errors"].append("ext_bad_actions: standard row names refused: %s" % ",".join(std_hit))
    for aid in actions:
        if not EXT_ACTION_ID_RE.match(str(aid)):
            rep["errors"].append("ext_bad_actions: bad id %r" % (aid,))
    unknown, total, per_ok = [], 0, True
    for aid, body in sorted(actions.items()):
        frames = body.get("frames") if isinstance(body, dict) else None
        detail = {"frames": 0, "cells": [], "perFrame": [], "identity": None}
        rep["actions"][aid] = detail
        if not isinstance(frames, list) or not frames:
            if "ext_bad_actions" not in rep["errors"]:
                rep["errors"].append("ext_bad_actions: %s frames empty" % aid)
            per_ok = False
            continue
        detail["frames"] = len(frames)
        if len(frames) > EXT_MAX_FRAMES_PER_ACTION:
            rep["errors"].append("ext_too_many_frames: %s %d > %d"
                                 % (aid, len(frames), EXT_MAX_FRAMES_PER_ACTION))
            per_ok = False
        total += len(frames)
        for fr in frames:
            if not isinstance(fr, list) or len(fr) != 3:
                rep["errors"].append("ext_bad_actions: %s bad frame tuple" % aid)
                per_ok = False
                continue
            r_, c_, ms = fr
            if _ext_bad_int(r_, 0, rows - 1) or _ext_bad_int(c_, 0, cols - 1):
                rep["errors"].append("ext_cell_out_of_range: %s [%r,%r]" % (aid, r_, c_))
                per_ok = False
            if _ext_bad_int(ms, EXT_MIN_FRAME_MS, EXT_MAX_FRAME_MS):
                rep["errors"].append("ext_frame_ms: %s %r" % (aid, ms))
                per_ok = False
            detail["cells"].append([r_, c_, ms if isinstance(ms, int) else None])
    if total > EXT_MAX_TOTAL_FRAMES:
        rep["errors"].append("ext_budget_exceeded: %d frames > %d" % (total, EXT_MAX_TOTAL_FRAMES))
    anims = fields.get("animations")
    if not isinstance(anims, dict):
        rep["errors"].append("ext_bad_actions: animations missing")
        return rep
    extra_anim = sorted(set(anims) - EXT_ANIM_KEYS)
    if extra_anim:
        rep["errors"].append("ext_unknown_key: animations.%s" % ",".join(extra_anim))
    balance = anims.get("balance")
    if not isinstance(balance, list) or len(balance) != 6 or not all(
            isinstance(x, str) and x in actions for x in balance):
        rep["errors"].append("ext_bad_balance")
    else:
        rep["balance"] = list(balance)
    events = anims.get("events")
    if not isinstance(events, dict) or set(events) != EXT_EVENT_KEYS or not all(
            isinstance(x, str) and x in actions for x in events.values()):
        rep["errors"].append("ext_bad_events")
    else:
        rep["events"] = {k: v for k, v in sorted(events.items())}
    sleep = anims.get("sleep")
    set_ids = []
    if not isinstance(sleep, list) or not (1 <= len(sleep) <= 4):
        rep["errors"].append("ext_bad_sleep")
    else:
        out_sleep = []
        for s in sleep:
            if not isinstance(s, dict) or not EXT_ACTION_ID_RE.match(str(s.get("id"))) \
                    or not isinstance(s.get("loop"), list) or not s["loop"] \
                    or not all(isinstance(x, str) and x in actions for x in
                               (list(s.get("loop") or []) + list(s.get("start") or []) + list(s.get("end") or []))):
                rep["errors"].append("ext_bad_sleep: set %r" % (s.get("id"),))
                per_ok = False
                continue
            set_ids.append(s["id"])
            out_sleep.append({"id": s["id"], "start": list(s.get("start") or []),
                              "loop": list(s["loop"]), "end": list(s.get("end") or [])})
        rep["sleep"] = out_sleep
    for pool in ("click", "impact", "whisper", "weather"):
        pv = anims.get(pool)
        if pv is None:
            continue
        if not isinstance(pv, list) or not (1 <= len(pv) <= 8) or not all(
                isinstance(x, str) and x in actions for x in pv):
            rep["errors"].append("ext_bad_pool: %s" % pool)
    rep["totals"] = {"actions": len(actions), "frames": total}
    if not per_ok or rep["errors"]:
        return rep
    _ext_analyze_pixels(rep, a_raw, actions, cw, ch)
    return rep


def _ext_analyze_pixels(rep, a_raw, actions, cw, ch):
    """Pillow 真实解码后的逐帧判定：空白 / 相邻重复 / 裁切 / 身份漂移 / 主色族占比。"""
    from PIL import Image
    import io as _io
    try:
        with Image.open(_io.BytesIO(a_raw)) as im:
            im.load()
            rgba = im.convert("RGBA")
            size = im.size
    except Exception as exc:
        rep["errors"].append("ext_atlas_decode_failed: %s: %s" % (type(exc).__name__, exc))
        return
    rep["atlas"] = {"size": list(size), "sha256": _sha256_bytes(a_raw)}
    for aid, detail in sorted(rep["actions"].items()):
        prev_bytes = None
        dominants = []
        family_shares = []
        for cell in detail["cells"]:
            r_, c_, ms = cell
            box = (c_ * cw, r_ * ch, (c_ + 1) * cw, (r_ + 1) * ch)
            crop = rgba.crop(box)
            bb = crop.getbbox()
            info = {"cell": [r_, c_], "ms": ms, "bbox": list(bb) if bb else None}
            if bb is None:
                info["blank"] = True
                rep["errors"].append("ext_blank_frame: %s [%d,%d]" % (aid, r_, c_))
            else:
                x0, y0, x1, y1 = bb
                touch = [s for s, v in zip(("left", "top", "right", "bottom"),
                                           (x0 == 0, y0 == 0, x1 == cw, y1 == ch)) if v]
                if touch:
                    info["touches"] = touch
                    rep["errors"].append("ext_clipped_frame: %s [%d,%d] %s" % (aid, r_, c_, ",".join(touch)))
                px = crop.load()
                counts = {}
                opaque = 0
                for yy in range(bb[1], bb[3]):
                    for xx in range(bb[0], bb[2]):
                        pr = px[xx, yy]
                        if pr[3] >= 8:
                            opaque += 1
                            counts[pr[:3]] = counts.get(pr[:3], 0) + 1
                dom = max(counts.items(), key=lambda kv: kv[1])[0] if counts else None
                share = (counts[dom] / opaque) if (dom and opaque) else 0.0
                info["dominant"] = list(dom) if dom else None
                info["dominantShare"] = round(share, 4)
                # 色族占比：与该帧主色 RGB 距离 ≤40 的像素占比（像素画的同族描色
                # 会拆成多个相近深色，单色占比天然偏低，族占比才是身份信号）
                if dom and opaque:
                    near = sum(n for c, n in counts.items()
                               if (c[0] - dom[0]) ** 2 + (c[1] - dom[1]) ** 2 + (c[2] - dom[2]) ** 2 <= 1600)
                    family_shares.append(near / opaque)
                else:
                    family_shares.append(0.0)
                dominants.append(tuple(dom) if dom else None)
            if prev_bytes is not None and bb is not None and crop.tobytes() == prev_bytes:
                info["duplicateWithPrev"] = True
                rep["errors"].append("ext_duplicate_frames: %s adjacent cells %s"
                                     % (aid, info["cell"]))
            prev_bytes = crop.tobytes() if bb is not None else None
            detail["perFrame"].append(info)
        if dominants and all(d is not None for d in dominants):
            from collections import Counter
            mode_color, _n = Counter(dominants).most_common(1)[0]
            drift = [i for i, d in enumerate(dominants) if d != mode_color]
            detail["identity"] = {"modeColor": list(mode_color), "driftFrames": drift,
                                  "familyShareMin": round(min(family_shares), 4) if family_shares else 0.0}
            if drift:
                rep["errors"].append("ext_identity_drift: %s frames %s"
                                     % (aid, ",".join(str(i) for i in drift)))
            weakest = min(family_shares) if family_shares else 0.0
            if weakest < EXT_IDENTITY_MIN_SHARE:
                rep["warnings"].append("ext_weak_identity: %s dominant family share %.3f < %.2f"
                                       % (aid, weakest, EXT_IDENTITY_MIN_SHARE))


def main(argv=None):
    ap = argparse.ArgumentParser(
        prog="pet_atlas_qa.py",
        description="Read-only QA for a local pet package (ZIP or manifest+atlas pair). "
                    "Development tool: requires Pillow for decoding (users do not need it).")
    ap.add_argument("paths", nargs="*", help="ZIP / directory / pet.json / atlas file (1 or 2 paths)")
    ap.add_argument("--json", metavar="OUT", help="write the JSON report to OUT instead of stdout")
    ap.add_argument("--pil-path", metavar="DIR", help="site-packages dir carrying PIL (isolated runs)")
    ap.add_argument("--ext", metavar="SIDECAR", default=None,
                    help="pet-animations.json 扩展 sidecar（specs/smart-pet-animations.md §5）："
                         "校验描述符并对扩展图集做逐帧 QA（atlas 文件取 sidecar 同目录 atlas.path）")
    ap.add_argument("--ext-sha", metavar="HEX", default=None,
                    help="可选：钉死 sidecar 文件的 sha256（受信内置扩展的哈希核对）")
    args = ap.parse_args(argv)
    if args.ext:
        if args.paths:
            _die("--ext 与位置 paths 互斥（扩展图集路径取 sidecar 同目录 atlas.path）")
        _require_pillow(args.pil_path)
        rep = inspect_ext(args.ext, args.ext_sha)
        payload = json.dumps({"tool": "pet_atlas_qa", "mode": "ext", "ok": not rep["errors"],
                              "ext": rep, "errorCount": len(rep["errors"]),
                              "warningCount": len(rep["warnings"])}, ensure_ascii=False, indent=1)
        if args.json:
            out = Path(args.json)
            if str(out.parent) and not out.parent.exists():
                out.parent.mkdir(parents=True)
            out.write_text(payload + "\n", encoding="utf-8")
            sys.stderr.buffer.write(("pet_atlas_qa: report written to %s (%s)\n"
                                     % (args.json, "ok" if not rep["errors"] else "errors=%d" % len(rep["errors"]))).encode("utf-8", "replace"))
            sys.stderr.buffer.flush()
        else:
            sys.stdout.buffer.write((payload + "\n").encode("utf-8"))
            sys.stdout.buffer.flush()
        return 0 if not rep["errors"] else 1
    if not args.paths:
        _die("need 1-2 paths, or --ext SIDECAR")
    if len(args.paths) > 2:
        _die("at most 2 paths (a pair for the V1/V2 first-9-rows comparison)")
    _require_pillow(args.pil_path)
    reports = [inspect_path(p) for p in args.paths]
    pair = None
    if len(reports) == 2:
        pair = _compare_first9(reports[0], reports[1])
    errors = []
    warnings = []
    for r in reports:
        errors.extend(r["errors"])
        warnings.extend(r["warnings"])
    if pair and pair.get("error"):
        errors.append("pair: " + pair["error"])
    report = {"tool": "pet_atlas_qa", "python": sys.version.split()[0], "ok": not errors,
              "inputs": reports, "pair": pair, "errorCount": len(errors),
              "warningCount": len(warnings)}
    for r in report["inputs"]:
        r.pop("_atlasRaw", None)  # 内部解码缓存不进 JSON
    payload = json.dumps(report, ensure_ascii=False, indent=1)
    if args.json:
        out = Path(args.json)
        if str(out.parent) and not out.parent.exists():
            out.parent.mkdir(parents=True)
        out.write_text(payload + "\n", encoding="utf-8")
        note = "ok" if report["ok"] else "errors=%d" % len(errors)
        sys.stderr.buffer.write(("pet_atlas_qa: report written to %s (%s)\n"
                                 % (args.json, note)).encode("utf-8", "replace"))
        sys.stderr.buffer.flush()
    else:
        # stdout 只输出 JSON，按 UTF-8 字节写出（不受 Windows 区域代码页影响）
        sys.stdout.buffer.write((payload + "\n").encode("utf-8"))
        sys.stdout.buffer.flush()
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
