# -*- coding: utf-8 -*-
"""合成宠物图集夹具（纯标准库，不含任何角色素材）。

产出三类东西，供 B 的 QA 测试与 D 的 ZIP/图片安全测试复用：
1. 合成 V1/V2 图集（PNG，手写 zlib+struct 编码）：每格是可区分的色块 + 位置唯一的白色标记，
   「帧互异」「未用格透明」「包围盒」「脚底锚点」都可直接断言；V2 的前 9 行与 V1 逐字节一致。
2. 合法 ZIP 与攻击变体 ZIP：重复名、大小写冲突、穿越名、symlink 外部属性、加密位、
   超比压缩、CRC 错。导出函数名清楚，D 直接 import 调用。
3. 最小 WebP/PNG 头部件构造（RIFF/WEBP/VP8X 含/不含动画位、VP8、VP8L；PNG 含/不含 acTL）。
   注意：这些只保证字节级头结构，不是完整可解码图像，仅供头部解析测试。

模块级零副作用：只定义函数与常量；不写文件、不读环境。
"""
import json
import struct
import zlib

CELL_W, CELL_H, COLS = 192, 208, 8
ROWS_STD = [6, 8, 8, 4, 5, 8, 6, 6, 6]
ACTIONS = ["idle", "running-right", "running-left", "waving",
           "jumping", "failed", "waiting", "running", "review"]
SIZE_V1 = (1536, 1872)
SIZE_V2 = (1536, 2288)
# 默认在用格色块（x0, y0, x1, y1，exclusive）：不触边，底边 190、水平中心 85
DEFAULT_BOX = (20, 30, 150, 190)
MANIFEST_NAME = "pet.json"
ATLAS_NAMES = ("spritesheet.webp", "spritesheet.png")


# ---------------------------------------------------------------- PNG 编码

def _png_chunk(ctype, data):
    return (struct.pack(">I", len(data)) + ctype + data
            + struct.pack(">I", zlib.crc32(ctype + data) & 0xFFFFFFFF))


def png_bytes(width, height, rows):
    """rows: 每行一个 bytearray/bytes，长 width*4（RGBA）。返回完整 PNG 字节。"""
    assert len(rows) == height
    raw = bytearray()
    for row in rows:
        raw.append(0)  # filter: None
        raw += row
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n"
            + _png_chunk(b"IHDR", ihdr)
            + _png_chunk(b"IDAT", zlib.compress(bytes(raw), 9))
            + _png_chunk(b"IEND", b""))


def save_png(path, width, height, rows):
    data = png_bytes(width, height, rows)
    with open(path, "wb") as fh:
        fh.write(data)
    return data


# ---------------------------------------------------------------- 图集合成

def atlas_rows(version, used_box=DEFAULT_BOX, clip_cells=(), empty_cells=(),
               unused_nonempty=(), alpha_edge=False):
    """合成图集的 RGBA 行。version=1 → 9 行，version=2 → 11 行（前 9 行与 V1 一致）。

    - 每个在用格：used_box 实心色块（颜色随 (row,col) 变化）+ 格内位置唯一的白色 8x4 标记
      → 任意两帧字节不同、bbox 恒为 used_box。
    - clip_cells 里的格把色块改为 (0, y0, 192, y1)（左右触边 → QA 报裁切）。
    - empty_cells 里的在用格全透明（QA 报空必用格）。
    - unused_nonempty 里的未用格画 8x8 灰块（QA 报未用格非空；V2 row0col6 属容忍扩展）。
    - alpha_edge=True 时在色块外画一圈 alpha=5 的像素（QA 的 alpha 1..7 统计非零）。
    返回 (width, height, rows)。
    """
    counts = ROWS_STD + ([8, 8] if version == 2 else [])
    n_rows = len(counts)
    width, height = COLS * CELL_W, n_rows * CELL_H
    blank = bytearray(width * 4)
    rows = [bytearray(blank) for _ in range(height)]
    x0, y0, x1, y1 = used_box
    bw, bh = x1 - x0, y1 - y0
    for row in range(n_rows):
        for col in range(COLS):
            gx, gy = col * CELL_W, row * CELL_H
            used = col < counts[row]
            if used and (row, col) in empty_cells:
                continue
            if not used:
                if (row, col) in unused_nonempty:
                    for yy in range(8):
                        strip = bytes([128, 128, 128, 255]) * 8
                        rows[gy + 5 + yy][gx * 4 + 5 * 4: gx * 4 + 13 * 4] = strip
                continue
            bx0, bx1 = (0, CELL_W) if (row, col) in clip_cells else (x0, x1)
            fill = bytes(((37 * row + 17 * col + 60) % 256,
                          (53 * row + 29 * col + 90) % 256,
                          (97 * row + 71 * col + 140) % 256, 255))
            strip = fill * (bx1 - bx0)
            for yy in range(y0, y1):
                rows[gy + yy][gx * 4 + bx0 * 4: gx * 4 + bx1 * 4] = strip
            # 位置唯一的白色标记：col 0..7 → x 偏移唯一；row 0..10 → y 偏移唯一
            tx = x0 + (col * 8) % (bw - 8)
            ty = y0 + (row * 8) % (bh - 4)
            tag = bytes([255, 255, 255, 255]) * 4
            for yy in range(ty, ty + 4):
                rows[gy + yy][gx * 4 + tx * 4: gx * 4 + tx * 4 + 16] = tag
            if alpha_edge:
                faint = bytes([fill[0], fill[1], fill[2], 5]) * (bx1 - bx0)
                yy = y0 - 3
                rows[gy + yy][gx * 4 + bx0 * 4: gx * 4 + bx1 * 4] = faint
    return width, height, rows


def atlas_png_bytes(version, **kwargs):
    width, height, rows = atlas_rows(version, **kwargs)
    return png_bytes(width, height, rows), width, height


def build_pair_bytes(pet_id="qa-pet", **kwargs):
    """一次生成 V1+V2：V2 先绘 11 行，V1 取其前 1872 行 → 两包前 9 行逐字节一致。

    返回 (v1_png, v2_png, v1_manifest_bytes, v2_manifest_bytes)。
    """
    width, height, rows2 = atlas_rows(2, **kwargs)
    v2 = png_bytes(width, height, rows2)
    rows1 = [bytes(r) for r in rows2[:SIZE_V1[1]]]
    v1 = png_bytes(width, SIZE_V1[1], rows1)
    return v1, v2, manifest_bytes(pet_id, version=None), manifest_bytes(pet_id, version=2)


# ---------------------------------------------------------------- manifest

def manifest_bytes(pet_id="qa-pet", display=None, description=None,
                   spritesheet_path="spritesheet.png", version=None, extra=None):
    """version=None → 省略 spriteVersionNumber（V1 语义）；2 → 显式 V2。extra 合并额外键。"""
    m = {"id": pet_id,
         "displayName": display if display is not None else "QA Pet",
         "description": description if description is not None else "synthetic fixture, no character art",
         "spritesheetPath": spritesheet_path}
    if version is not None:
        m["spriteVersionNumber"] = version
    if extra:
        m.update(extra)
    return (json.dumps(m, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def write_package_dir(root, version, pet_id="qa-pet", declare_version=...,
                      manifest_extra=None, **atlas_kwargs):
    """写一个目录包（pet.json + spritesheet.png）。declare_version 用 ... 表示按 version 缺省。"""
    import os
    os.makedirs(root, exist_ok=True)
    png, _, _ = atlas_png_bytes(version, **atlas_kwargs)
    decl = version if declare_version is ... else declare_version
    m = manifest_bytes(pet_id, version=decl, extra=manifest_extra)
    with open(os.path.join(root, MANIFEST_NAME), "wb") as fh:
        fh.write(m)
    atlas = os.path.join(root, "spritesheet.png")
    with open(atlas, "wb") as fh:
        fh.write(png)
    return {"root": root, "manifest": m, "atlas_path": atlas, "atlas_bytes": png}


def build_pair_dirs(root1, root2, pet_id="qa-pet", **atlas_kwargs):
    """V1 目录 + V2 目录，共享同一份绘制结果（前 9 行逐字节一致）。"""
    import os
    v1, v2, m1, m2 = build_pair_bytes(pet_id, **atlas_kwargs)
    for root, mb, ab in ((root1, m1, v1), (root2, m2, v2)):
        os.makedirs(root, exist_ok=True)
        with open(os.path.join(root, MANIFEST_NAME), "wb") as fh:
            fh.write(mb)
        with open(os.path.join(root, "spritesheet.png"), "wb") as fh:
            fh.write(ab)
    return root1, root2


# ---------------------------------------------------------------- 手写 ZIP

_ZLH = struct.Struct("<4sHHHHHIIIHH")
_ZCD = struct.Struct("<4sHHHHHHIIIHHHHHII")
_ZEOCD = struct.Struct("<4sHHHHIIH")
_DOS_TIME, _DOS_DATE = 0, 0x5689  # 固定时间戳，保证字节可复现


def zip_archive_bytes(entries, flags_by_name=None, method_by_name=None,
                      crc_override=None, attr_by_name=None):
    """entries: [(name, data)]。手写 PKZIP（stored/deflate），支持逐条目覆盖
    general-purpose flag、压缩方法、CRC 与 external_attr（攻击变体构造的底层入口）。"""
    flags_by_name = flags_by_name or {}
    method_by_name = method_by_name or {}
    crc_override = crc_override or {}
    attr_by_name = attr_by_name or {}
    body = bytearray()
    central = bytearray()
    offsets = []
    for name, data in entries:
        nb = name.encode("utf-8")
        crc = zlib.crc32(data) & 0xFFFFFFFF
        if name in crc_override:
            crc = crc_override[name]
        method = method_by_name.get(name, 8 if len(data) > 64 else 0)
        if method == 8:
            payload = zlib.compress(data, 9)[2:-4]
        else:
            payload = data
        flag = flags_by_name.get(name, 0)
        attr = attr_by_name.get(name, 0)
        offsets.append(len(body))
        body += _ZLH.pack(b"PK\x03\x04", 20, flag, method, _DOS_TIME, _DOS_DATE,
                          crc, len(payload), len(data), len(nb), 0) + nb + payload
        central += _ZCD.pack(b"PK\x01\x02", 20, 20, flag, method, _DOS_TIME, _DOS_DATE,
                             crc, len(payload), len(data), len(nb), 0, 0, 0, 0, attr,
                             offsets[-1]) + nb
    eocd = _ZEOCD.pack(b"PK\x05\x06", 0, 0, len(entries), len(entries),
                       len(central), len(body), 0)
    return bytes(body) + bytes(central) + eocd


def _fixture_members(dirname="qa-pet", pet_id="qa-pet", version=2):
    png, _, _ = atlas_png_bytes(version)
    m = manifest_bytes(pet_id, version=version if version == 2 else None,
                       spritesheet_path="spritesheet.png")
    return (dirname + "/" + MANIFEST_NAME, m), (dirname + "/spritesheet.png", png)


def make_valid_zip(path, dirname="qa-pet", pet_id="qa-pet", version=2):
    """合法两文件 ZIP。返回成员名映射。"""
    (mn, m), (an, a) = _fixture_members(dirname, pet_id, version)
    with open(path, "wb") as fh:
        fh.write(zip_archive_bytes([(mn, m), (an, a)]))
    return {"manifest": mn, "atlas": an}


def make_duplicate_names_zip(path, dirname="qa-pet", version=2):
    """同一成员名出现两次（local + central 各两条）。"""
    (mn, m), (an, a) = _fixture_members(dirname, "qa-pet", version)
    with open(path, "wb") as fh:
        fh.write(zip_archive_bytes([(mn, m), (mn, m), (an, a)]))
    return {"manifest": mn, "atlas": an}


def make_case_collision_zip(path, dirname="qa-pet", version=2):
    """仅大小写不同的两个 manifest（casefold 冲突）。"""
    (mn, m), (an, a) = _fixture_members(dirname, "qa-pet", version)
    clash = dirname + "/Pet.json"
    with open(path, "wb") as fh:
        fh.write(zip_archive_bytes([(mn, m), (clash, m), (an, a)]))
    return {"manifest": mn, "clash": clash, "atlas": an}


def make_traversal_zip(path, dirname="qa-pet", version=2):
    """图集名带 ../ 穿越段。"""
    (mn, m), (an, a) = _fixture_members(dirname, "qa-pet", version)
    evil = dirname + "/../evil/spritesheet.png"
    with open(path, "wb") as fh:
        fh.write(zip_archive_bytes([(mn, m), (evil, a)]))
    return {"manifest": mn, "atlas": evil}


def make_symlink_zip(path, dirname="qa-pet", version=2):
    """图集成员带 symlink 外部属性（mode 高位 S_IFLNK），目标是绝对路径文本。"""
    (mn, m), (an, a) = _fixture_members(dirname, "qa-pet", version)
    with open(path, "wb") as fh:
        fh.write(zip_archive_bytes([(mn, m), (an, b"/etc/passwd")],
                                   attr_by_name={an: (0xA1FF << 16)}))
    return {"manifest": mn, "atlas": an}


def make_encrypted_zip(path, dirname="qa-pet", version=2):
    """图集成员置加密位（数据实为明文，仅标志位）。"""
    (mn, m), (an, a) = _fixture_members(dirname, "qa-pet", version)
    with open(path, "wb") as fh:
        fh.write(zip_archive_bytes([(mn, m), (an, a)],
                                   flags_by_name={an: 0x1}))
    return {"manifest": mn, "atlas": an}


def make_bad_crc_zip(path, dirname="qa-pet", version=2):
    """图集成员 CRC 与数据不符。"""
    (mn, m), (an, a) = _fixture_members(dirname, "qa-pet", version)
    with open(path, "wb") as fh:
        fh.write(zip_archive_bytes([(mn, m), (an, a)],
                                   crc_override={an: 0xDEADBEEF}))
    return {"manifest": mn, "atlas": an}


def make_bomb_zip(path, dirname="qa-pet", version=2):
    """图集成员是 1 MiB 全零（deflate 超比压缩）。"""
    (mn, m), _ = _fixture_members(dirname, "qa-pet", version)
    bomb = dirname + "/spritesheet.png"
    with open(path, "wb") as fh:
        fh.write(zip_archive_bytes([(mn, m), (bomb, bytes(1024 * 1024))]))
    return {"manifest": mn, "atlas": bomb}


# ---------------------------------------------------------------- 头部件

def _riff_chunk(fourcc, payload):
    return fourcc + struct.pack("<I", len(payload)) + payload


def webp_header_bytes(variant="vp8x", animation=False):
    """最小 WebP 头部件（仅头结构，非完整可解码流）：
    - vp8x: VP8X 扩展头（animation=True 时置动画位）+ 合法画布 192x208
    - vp8:  VP8 简单 lossy 头（含 0x9D 0x01 0x2A 签名与 192x208 尺寸字段）
    - vp8l: VP8L 无损头（0x2F 签名字节 + 14bit 尺寸字段）
    - not_webp: RIFF 容器但 fourcc 不是 WEBP
    """
    if variant == "vp8x":
        flags = 0x02 if animation else 0x00  # bit1 = animation
        payload = bytes([flags, 0, 0, 0]) \
            + struct.pack("<I", 192 - 1)[:3] + struct.pack("<I", 208 - 1)[:3]
        chunks = _riff_chunk(b"VP8X", payload)
    elif variant == "vp8":
        # frame tag(3) + start code 0x9D 0x01 0x2A + 尺寸 14bit each
        payload = bytes([0xA0, 0x0F, 0x00, 0x9D, 0x01, 0x2A]) \
            + struct.pack("<HH", 192 & 0x3FFF, 208 & 0x3FFF)
        chunks = _riff_chunk(b"VP8 ", payload)
    elif variant == "vp8l":
        bits = (0 << 14) | (191 & 0x3FFF)  # 占位尺寸字段（合法形，非完整流）
        payload = b"\x2f" + struct.pack("<I", bits)[:4]
        chunks = _riff_chunk(b"VP8L", payload)
    elif variant == "not_webp":
        return b"RIFF" + struct.pack("<I", 4) + b"JUNK"
    else:
        raise ValueError("unknown variant: %s" % variant)
    body = b"WEBP" + chunks
    return b"RIFF" + struct.pack("<I", len(body)) + body


def png_header_bytes(width=4, height=4, with_actl=False, actl_frames=2):
    """可解码的小 PNG；with_actl=True 时在 IDAT 前插入声称 actl_frames 帧的 acTL
    （无 fcTL/fdAT 帧 → 「声称动画但无帧数据」，供 APNG 头检测测试）。"""
    row = bytes([90, 140, 200, 255]) * width
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    raw = b""
    for _ in range(height):
        raw += b"\x00" + row
    out = b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr)
    if with_actl:
        out += _png_chunk(b"acTL", struct.pack(">II", actl_frames, 0))
    out += _png_chunk(b"IDAT", zlib.compress(raw, 9)) + _png_chunk(b"IEND", b"")
    return out
