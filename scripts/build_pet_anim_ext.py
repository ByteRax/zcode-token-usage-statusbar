# -*- coding: utf-8 -*-
"""build_pet_anim_ext.py — 智谱娘专属扩展动画派生（开发专用；用户运行不需要）。

输入：src/pet/07-builtin-asset.cjs 内嵌的智谱娘 V2 包（1536×2288 spritesheet.webp，192×208 格，
脚底锚点 (100,182)）。从原图集帧程序化派生新帧（同一角色、同一调色板、同锚点）：
翻转/压扁/倾斜/位移、瞳色像素定位合成闭眼线、眨眼节奏，叠加原创逐像素道具
（思考泡/Zzz/汗滴/心形/星星/钱袋六态/扳手/时钟/纸箱/音符）。

输出：
  1. 扩展图集（无损 WebP，8 列 × 9 行 × 192×208）+ pet-animations.json（schemaVersion 1）描述符；
  2. --emit 时把两者 base64/原文内嵌进 src/pet/15-anim-ext-asset.cjs（07 同款形态，字节完整性由
     加载时 SHA-256 钉死）；产物提交入库，本脚本只按需重跑（不做构建期重生成，避免编码器差异）；
  3. --evidence DIR 时导出逐动作联系表 PNG 与 preview.html（视觉 QA 用）。

QA 契约（specs/smart-pet-animations.md §5）：相邻帧不重复到无法区分、逐帧非空白、不触透明边界、
动作内主色一致（身份）。授权：维护者本人的二创并确认衍生分发授权（THIRD_PARTY_NOTICES.md
「智谱娘 · 小谱」节 2026-12-03 追加说明）。

用法：
    python3 -I scripts/build_pet_anim_ext.py --emit [--evidence DIR]
    python3 -I scripts/build_pet_anim_ext.py --check   # 只核对已提交 15 分片与重生成结果一致
"""
import argparse
import base64
import hashlib
import io
import json
import re
import sys
import zipfile
from pathlib import Path

from PIL import Image

REPO = Path(__file__).resolve().parents[1]
CW, CH = 192, 208
COLS, ROWS = 8, 9
ANCHOR_X, ANCHOR_Y = 100, 182

# 调色板：全部取自原图集既有色（身份一致），道具新增色仅金银粉三族并保持低占比
HAIR = (41, 40, 62)
HAIR_D = (23, 24, 39)
HAIR_L = (60, 57, 85)
WHITE = (242, 238, 249)
WHITE_D = (200, 198, 222)
SKIN = (248, 222, 207)
BLUSH = (233, 162, 165)
IRIS = (113, 136, 206)
IRIS_L = (168, 189, 248)
GOLD = (240, 200, 96)
BROWN = (139, 94, 60)
GRAY = (105, 100, 132)

BUILTIN_HEADER = "const PET_BUILTIN_ZIP_B64 ="
EMIT_PATH = REPO / "src" / "pet" / "15-anim-ext-asset.cjs"


def _load_builtin_atlas():
    src = (REPO / "src" / "pet" / "07-builtin-asset.cjs").read_text(encoding="utf-8")
    m = re.search(r"const PET_BUILTIN_ZIP_B64 =\s*\"([^\"']+)", src, re.S)
    if not m:
        raise SystemExit("07-builtin-asset.cjs 里找不到 PET_BUILTIN_ZIP_B64")
    raw = base64.b64decode(m.group(1))
    zf = zipfile.ZipFile(io.BytesIO(raw))
    names = zf.namelist()
    atlas_name = [n for n in names if n.endswith(("spritesheet.webp", "spritesheet.png"))][0]
    manifest = json.loads(zf.read([n for n in names if n.endswith("pet.json")][0]).decode("utf-8"))
    return raw, zf.read(atlas_name), manifest


# ---------------------------------------------------------------- 帧变换（锚点保持）

def _content_box(cell):
    bb = cell.getchannel("A").getbbox()
    return bb


def _shift(cell, dx, dy):
    out = Image.new("RGBA", cell.size, (0, 0, 0, 0))
    out.paste(cell, (dx, dy))
    return out


def _squash(cell, fy, fx=1.0, ax=ANCHOR_X, ay=ANCHOR_Y):
    """绕脚底锚点缩放内容（NEAREST，像素风不引入插值色）。"""
    bb = _content_box(cell)
    if not bb:
        return cell.copy()
    region = cell.crop(bb)
    w = max(1, round(region.width * fx))
    h = max(1, round(region.height * fy))
    region = region.resize((w, h), Image.NEAREST)
    out = Image.new("RGBA", cell.size, (0, 0, 0, 0))
    px = ax - round((ax - bb[0]) * fx)
    py = ay - round((ay - bb[1]) * fy)
    out.paste(region, (px, py))
    return out


def _shear(cell, k, ax=ANCHOR_X, ay=ANCHOR_Y):
    """绕锚点的行剪切（小角度倾斜/碰撞晃动）。k>0 头向左倒。"""
    bb = _content_box(cell)
    if not bb:
        return cell.copy()
    out = Image.new("RGBA", cell.size, (0, 0, 0, 0))
    for y in range(bb[1], bb[3]):
        dx = round((y - ay) * k)
        strip = cell.crop((bb[0], y, bb[2], y + 1))
        out.paste(strip, (bb[0] + dx, y))
    return out


def _paste_art(cell, art, pal, x, y, unit=2):
    px = cell.load()
    for ry, row in enumerate(art):
        for rx, ch in enumerate(row):
            col = pal.get(ch)
            if not col:
                continue
            for dy in range(unit):
                for dx in range(unit):
                    xx, yy = x + rx * unit + dx, y + ry * unit + dy
                    if 0 <= xx < CW and 0 <= yy < CH:
                        px[xx, yy] = (col[0], col[1], col[2], 255)


# ---------------------------------------------------------------- 眼睛合成

EYE_IRIS = (83, 86, 129)      # 蓝灰瞳（眼区内实测主瞳色）
EYE_IRIS_ALT = (113, 136, 206)
EYE_GLINT = (168, 189, 248)   # 瞳内高光
EYE_WHITE = (242, 238, 249)   # 眼白（与头饰/裙白同色，只在瞳簇邻域内替换）


def _eye_clusters(cell):
    """按瞳色定位两只眼：找 EYE_IRIS/ALT/GLINT 像素、按 x 空隙分簇、取像素最多的前两簇，
    再向四周扩到眼白框。返回 [(x0,x1,y0,y1)]（左右按 x 排序）。"""
    px = cell.load()
    pts = []
    for y in range(0, 140):   # 眼只在头区；避免把下半身蓝灰像素算进来
        for x in range(CW):
            p = px[x, y]
            if p[3] >= 8 and p[:3] in (EYE_IRIS, EYE_IRIS_ALT, EYE_GLINT):
                pts.append((x, y))
    if not pts:
        return []
    pts.sort()
    raw = []
    cur = [pts[0]]
    for pt in pts[1:]:
        if pt[0] - cur[-1][0] <= 8 and pt[1] - cur[-1][1] <= 6:
            cur.append(pt)
        else:
            raw.append(cur)
            cur = [pt]
    raw.append(cur)
    raw.sort(key=len, reverse=True)
    out = []
    for cl in raw[:2]:
        xs = [p[0] for p in cl]
        ys = [p[1] for p in cl]
        x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
        # 向外扩到眼白框边界（连续 WHITE 像素停止）
        def white_row(y, xa, xb):
            return any(px[x, y][3] >= 8 and px[x, y][:3] == EYE_WHITE for x in range(max(0, xa), min(CW, xb + 1)))
        while x0 > 0 and white_row_range(px, y0, y1, x0 - 1):
            x0 -= 1
        while x1 < CW - 1 and white_row_range(px, y0, y1, x1 + 1):
            x1 += 1
        while y0 > 0 and px[x0, y0 - 1][3] >= 8 and px[x0, y0 - 1][:3] == EYE_WHITE:
            y0 -= 1
        while y1 < CH - 1 and px[x0, y1 + 1][3] >= 8 and px[x0, y1 + 1][:3] == EYE_WHITE:
            y1 += 1
        out.append((x0, x1, y0, y1))
    out.sort()
    return out


def white_row_range(px, y0, y1, x):
    for y in range(y0, min(y1, CH - 1) + 1):
        p = px[x, y]
        if p[3] >= 8 and p[:3] == EYE_WHITE:
            return True
    return False


def _eyes_closed(cell):
    """整个眼框（白框+瞳）→ 肤色，下 1/4 处画 2px 厚闭眼线（两端外延下垂 1px）。"""
    out = cell.copy()
    px = out.load()
    for (x0, x1, y0, y1) in _eye_clusters(out):
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                if px[x, y][3] >= 8 and px[x, y][:3] in (EYE_IRIS, EYE_IRIS_ALT, EYE_GLINT, EYE_WHITE):
                    px[x, y] = (SKIN[0], SKIN[1], SKIN[2], 255)
        line_y = min(y0 + (y1 - y0) * 3 // 4, CH - 2)
        for dy in (0, 1):
            for x in range(max(0, x0 - 2), min(CW, x1 + 3)):
                yy = line_y + dy + (1 if (x <= x0 - 1 or x >= x1 + 2) and dy == 0 else 0)
                if yy < CH:
                    px[x, yy] = (HAIR_D[0], HAIR_D[1], HAIR_D[2], 255)
    return out


def _eyes_half(cell):
    """眼框上半（白框+瞳）→ 肤色，底行画细闭眼线（半垂）。"""
    out = cell.copy()
    px = out.load()
    for (x0, x1, y0, y1) in _eye_clusters(out):
        mid = (y0 + y1) // 2
        for y in range(y0, mid + 1):
            for x in range(x0, x1 + 1):
                if px[x, y][3] >= 8 and px[x, y][:3] in (EYE_IRIS, EYE_IRIS_ALT, EYE_GLINT, EYE_WHITE):
                    px[x, y] = (SKIN[0], SKIN[1], SKIN[2], 255)
        line_y = min(mid + 1, y1, CH - 1)
        for x in range(max(0, x0), min(CW, x1 + 1)):
            if px[x, line_y][3] >= 8 and px[x, line_y][:3] not in (HAIR_D,):
                px[x, line_y] = (HAIR_D[0], HAIR_D[1], HAIR_D[2], 255)
    return out


# ---------------------------------------------------------------- 原创道具（逐像素）

PAL_PROP = {"o": HAIR_D, "w": WHITE, "W": WHITE_D, "z": HAIR, "Z": WHITE, "b": IRIS, "r": BLUSH,
            "y": GOLD, "n": BROWN, "g": GRAY, "s": SKIN}

ZZZ_BIG = ["ZZZZZ", "...Z.", "..Z..", ".Z...", "ZZZZZ"]
ZZZ_SMALL = ["ZZZZ", "..Z.", ".Z..", "ZZZZ"]
THOUGHT = [
    "....oooo....",
    "..oowwwwoo..",
    ".owwwwwwwwo.",
    "owwwwwwwwwwo",
    ".owwwwwwwwo.",
    "..oowwwwoo..",
    "....oooo....",
]
DROP = [".b.", ".b.", "bbb", "bbb"]
HEART = [".r.r.", "rrrrr", "rrrrr", ".rrr.", "..r.."]
STAR = ["..y..", ".yyy.", "yyyyy", ".yyy.", "..y.."]
SPARK = ["..y..", "..y..", "yyyyy", "..y..", "..y.."]
NOTE = ["..zzz", "..z.z", "..z..", "..z..", "zzzz.", "z...."]
CLOCK = [
    "..oooo..",
    ".owwwwo.",
    "owwwkkwo",
    "owwwwwwo",
    "owwkwwwo",
    ".owwwwo.",
    "..oooo..",
]
WRENCH_A = ["....gg.", "...gggg", "...gg.g", "..gg...", ".gg....", "gg....."]
WRENCH_B = ["gg.....", ".gg....", "..gg...", "...gg.g", "...gggg", "....gg."]
BOX = [
    "nnnnnnnn",
    "nWWyyWWn",
    "nnnnnnnn",
    "nnnnnnnn",
    "nnnnnnnn",
    "nnnnnnnn",
]
BAG_BODY = [
    "..oooo..",
    "...oo...",
    "..oooo..",
    ".ozzzzo.",
    "ozzzzzzo",
    "ozzzzzzo",
    "ozzzzzzo",
    ".ozzzzo.",
    "..oooo..",
]
BAG_FULL = [
    "..yoy...",
    ".yoyoy..",
    "..oooo..",
    "...oo...",
    "..oooo..",
    ".ozyozo.",
    "ozzwwzzo",
    "ozzwwzzo",
    "ozzzzzzo",
    ".ozzzzo.",
    "..oooo..",
]
BAG_EMPTY = [
    "........",
    "........",
    "..oooo..",
    ".oz..zo.",
    "oz....zo",
    "oz....zo",
    "oz....zo",
    ".oz..zo.",
    "..oooo..",
]
BAG_FLIP = [
    "..oooo..",
    ".o....o.",
    "o......o",
    "o.o..o.o",
    ".o....o.",
    "..oooo..",
]


def _bag(state):
    """钱袋六态：满溢/叮当/如常/皱眉/空/无。"""
    if state == "full":
        return BAG_FULL
    if state == "ring":
        art = [row for row in BAG_BODY]
        return ["..y....y..",] + art
    if state == "ok":
        art = [row for row in BAG_BODY]
        art[5] = ".ozyzyzo."
        return art
    if state == "low":
        return [r.replace("z", ".") if 4 <= i <= 8 else r for i, r in enumerate(BAG_BODY)]
    if state == "hollow":
        return BAG_EMPTY
    return BAG_FLIP


# ---------------------------------------------------------------- 动作构建

class Atlas(object):
    def __init__(self, base):
        self.base = base  # 1536×2288 源图
        self.cells = {}   # (row,col) → PIL cell
        self.actions = {}  # id → [[row,col,ms]]


def build_all(base_img):
    atlas = Atlas(base_img)

    def src(key):
        return base_img.crop((key[1] * CW, key[0] * CH, (key[1] + 1) * CW, (key[0] + 1) * CH)).copy()

    IDLE0 = src((0, 0))
    IDLE1 = src((0, 1))
    WAIT0 = src((6, 0))
    FAILED0 = src((5, 0))
    REVIEW0 = src((8, 0))
    CLOSED = _eyes_closed(IDLE0)

    def put(aid, slots, mss, frames):
        assert len(slots) == len(frames) == len(mss), aid
        for i, (r, c) in enumerate(slots):
            atlas.cells[(r, c)] = frames[i]
        atlas.actions[aid] = [[r, c, mss[i]] for i, (r, c) in enumerate(slots)]

    # 思考：思考泡上下浮动 + 尾点交替
    think = []
    for i in range(4):
        c = IDLE0.copy()
        _paste_art(c, THOUGHT, PAL_PROP, 134, 16 + (i % 2) * 2)
        if i % 2 == 0:
            _paste_art(c, ["o"], PAL_PROP, 146, 40)
        else:
            _paste_art(c, ["o"], PAL_PROP, 142, 44)
        think.append(c)
    put("ext-think", [(0, i) for i in range(4)], [420, 380, 420, 380], think)

    # 生成：星光三处轮闪 + 身体轻跳
    gen = []
    spots = [(138, 26), (156, 44), (126, 62)]
    for i in range(4):
        c = IDLE1.copy()
        if i % 2 == 1:
            c = _shift(c, 0, -1)
        _paste_art(c, SPARK, PAL_PROP, *spots[i % 3])
        gen.append(c)
    put("ext-gen", [(0, 4 + i) for i in range(4)], [260, 260, 260, 260], gen)

    # 工具：扳手两向 + 第三帧星火
    tool = []
    for i in range(4):
        c = IDLE0.copy()
        _paste_art(c, WRENCH_A if i % 2 == 0 else WRENCH_B, PAL_PROP, 138, 26)
        if i == 2:
            _paste_art(c, SPARK, PAL_PROP, 156, 52)
        tool.append(c)
    put("ext-tool", [(1, i) for i in range(4)], [340, 340, 340, 340], tool)

    # 整理：纸箱 + 轻顿
    tidy = []
    for i in range(4):
        c = IDLE0.copy()
        if i % 2 == 1:
            c = _shift(c, 0, -1)
        _paste_art(c, BOX, PAL_PROP, 136, 30)
        tidy.append(c)
    put("ext-tidy", [(1, 4 + i) for i in range(4)], [400, 400, 400, 400], tidy)

    # 等待：时钟 + 下沉交替（wait0 自带 ? 号）
    wait = []
    for i in range(4):
        c = WAIT0.copy()
        if i % 2 == 1:
            c = _squash(c, 0.985)
        _paste_art(c, CLOCK, PAL_PROP, 138, 20)
        wait.append(c)
    put("ext-wait", [(2, i) for i in range(4)], [520, 520, 520, 520], wait)

    # 成功：星星两处轮闪 + 心形
    win = []
    for i in range(4):
        c = REVIEW0.copy()
        _paste_art(c, STAR, PAL_PROP, 140, 20 + (i % 2) * 4)
        if i >= 2:
            _paste_art(c, HEART, PAL_PROP, 128, 40)
        win.append(c)
    put("ext-win", [(2, 4 + i) for i in range(4)], [300, 300, 300, 300], win)

    # 失败：汗滴渐现
    lose = []
    for i in range(4):
        c = FAILED0.copy()
        if i >= 1:
            _paste_art(c, DROP, PAL_PROP, 148, 38 + i)
        lose.append(c)
    put("ext-lose", [(3, i) for i in range(4)], [360, 360, 360, 360], lose)

    # 点击：心形 + 小跳
    click = []
    hops = [0, -3, -1, 0]
    for i in range(4):
        c = _shift(IDLE0.copy(), 0, hops[i])
        _paste_art(c, HEART, PAL_PROP, 140, 24)
        click.append(c)
    put("ext-click", [(3, 4 + i) for i in range(4)], [140, 140, 180, 240], click)

    # 被拎：纵向拉伸晃动 + 汗
    lift = []
    for i, fy in enumerate([1.0, 1.10, 1.04, 1.12]):
        c = _squash(IDLE0.copy(), fy)
        if i >= 2:
            _paste_art(c, DROP, PAL_PROP, 148, 36)
        lift.append(c)
    put("ext-lift", [(4, i) for i in range(4)], [220, 220, 220, 220], lift)

    # 碰撞：左右倾斜 + 星星
    bump = []
    for i, k in enumerate([-0.09, 0.09, -0.05, 0.0]):
        c = _shear(IDLE0.copy(), k)
        if i < 3:
            _paste_art(c, STAR, PAL_PROP, 138 + i * 6, 20 + i * 4)
        bump.append(c)
    put("ext-bump", [(4, 4 + i) for i in range(4)], [160, 160, 160, 160], bump)

    # 余额六档（钱袋六态，主色仍是发色 → 身份一致）
    bag_states = ["full", "ring", "ok", "low", "hollow", "flip"]
    bag_slots = [(5, i) for i in range(6)]
    bag_frames = []
    for st in bag_states:
        c0 = IDLE0.copy()
        _paste_art(c0, _bag(st), PAL_PROP, 148, 22, unit=2)
        c1 = IDLE1.copy()
        _paste_art(c1, _bag(st), PAL_PROP, 148, 20, unit=2)
        bag_frames.append((c0, c1))
    put("bag-full", [bag_slots[0], (5, 6)], [600, 600], [bag_frames[0][0], bag_frames[0][1]])
    put("bag-ring", [bag_slots[1], (5, 7)], [400, 500], [bag_frames[1][0], bag_frames[1][1]])
    put("bag-ok", [bag_slots[2], (6, 6)], [640, 640], [bag_frames[2][0], bag_frames[2][1]])
    put("bag-frown", [bag_slots[3], (6, 7)], [640, 640], [
        (lambda c: _paste_art(c, _bag("low"), PAL_PROP, 148, 22, unit=2) or c)(FAILED0.copy()),
        (lambda c: _paste_art(c, DROP, PAL_PROP, 148, 52) or _paste_art(c, _bag("low"), PAL_PROP, 148, 24, unit=2) or c)(FAILED0.copy()),
    ])
    put("bag-hollow", [bag_slots[4], (7, 6)], [640, 640], [
        (lambda c: _paste_art(c, _bag("hollow"), PAL_PROP, 148, 22, unit=2) or c)(WAIT0.copy()),
        (lambda c: _paste_art(c, _bag("hollow"), PAL_PROP, 148, 24, unit=2) or c)(WAIT0.copy()),
    ])
    put("bag-gone", [bag_slots[5], (7, 7)], [640, 640], [
        (lambda c: _paste_art(c, _bag("flip"), PAL_PROP, 148, 26, unit=2) or c)(FAILED0.copy()),
        (lambda c: _paste_art(c, _bag("flip"), PAL_PROP, 148, 28, unit=2) or _paste_art(c, ["o"], PAL_PROP, 138, 60) or c)(FAILED0.copy()),
    ])

    # 梦话：闭眼轻压 + 音符/泡点交替
    dream_base = _squash(CLOSED.copy(), 0.97)
    dream = []
    for i in range(4):
        c = dream_base.copy()
        if i % 2 == 0:
            _paste_art(c, NOTE, PAL_PROP, 140, 28)
        else:
            _paste_art(c, ["o"], PAL_PROP, 146, 34)
        dream.append(c)
    put("ext-dream", [(6, 0), (6, 1), (6, 2), (6, 3)], [700, 700, 700, 700], dream)

    # 蹲睡三段（闭眼轻蹲，压扁少保持坐高）
    crouch_base0 = _squash(CLOSED.copy(), 0.93)
    crouch_start = [crouch_base0.copy(), _squash(CLOSED.copy(), 0.92)]
    put("sleep-crouch-start", [(7, 0), (7, 1)], [500, 500], crouch_start)
    crouch_loop = []
    for i in range(4):
        c = crouch_base0.copy()
        _paste_art(c, ZZZ_BIG if i % 2 == 0 else ZZZ_SMALL, PAL_PROP, 144 if i % 2 == 0 else 152, 18 if i % 2 == 0 else 34)
        crouch_loop.append(c)
    put("sleep-crouch-loop", [(7, 2), (7, 3), (7, 4), (7, 5)], [800, 500, 800, 500], crouch_loop)
    crouch_end_f0 = _shift(_eyes_half(crouch_base0.copy()), 0, -1)
    _paste_art(crouch_end_f0, STAR, PAL_PROP, 142, 26)
    crouch_end_f1 = _eyes_half(IDLE0.copy())
    _paste_art(crouch_end_f1, SPARK, PAL_PROP, 152, 40)
    put("sleep-crouch-end", [(7, 6), (7, 7)], [420, 420], [crouch_end_f0, crouch_end_f1])

    # 趴睡三段（压平伏地：明显更矮 + 横向摊开）
    prone_base = _squash(CLOSED.copy(), 0.78, 1.08)
    prone_start = [prone_base.copy(), _squash(CLOSED.copy(), 0.76, 1.09)]
    put("sleep-prone-start", [(8, 0), (8, 1)], [500, 500], prone_start)
    prone_loop = []
    for i in range(4):
        c = prone_base.copy()
        _paste_art(c, ZZZ_BIG if i % 2 == 0 else ZZZ_SMALL, PAL_PROP, 144 if i % 2 == 0 else 152, 14 if i % 2 == 0 else 30)
        prone_loop.append(c)
    put("sleep-prone-loop", [(8, 2), (8, 3), (8, 4), (8, 5)], [800, 500, 800, 500], prone_loop)
    prone_end_f0 = _eyes_half(prone_base.copy())
    prone_end_f1 = _eyes_half(prone_base.copy())
    _paste_art(prone_end_f1, STAR, PAL_PROP, 142, 22)
    put("sleep-prone-end", [(8, 6), (8, 7)], [420, 420], [prone_end_f0, prone_end_f1])

    return atlas


# ---------------------------------------------------------------- 组装与输出

def compose(atlas):
    out = Image.new("RGBA", (COLS * CW, ROWS * CH), (0, 0, 0, 0))
    for (r, c), cell in atlas.cells.items():
        out.paste(cell, (c * CW, r * CH))
    return out


def sidecar_of(png_bytes):
    return {
        "schemaVersion": 1,
        "petKey": "local-glm-girl",
        "requirePackage": {"sha256": None},  # build 时回填内置整包指纹
        "atlas": {"path": "anim-ext.webp", "sha256": None, "width": COLS * CW, "height": ROWS * CH,
                  "cellWidth": CW, "cellHeight": CH, "cols": COLS, "rows": ROWS},
        "actions": None,
        "animations": {
            "sleep": [
                {"id": "crouch", "start": ["sleep-crouch-start"], "loop": ["sleep-crouch-loop"], "end": ["sleep-crouch-end"]},
                {"id": "prone", "start": ["sleep-prone-start"], "loop": ["sleep-prone-loop"], "end": ["sleep-prone-end"]}
            ],
            "balance": ["bag-full", "bag-ring", "bag-ok", "bag-frown", "bag-hollow", "bag-gone"],
            "events": {
                "thinking": "ext-think", "typing": "ext-gen", "building": "ext-tool",
                "compacting": "ext-tidy", "subagent": "ext-tidy", "result": "ext-tidy",
                "waiting": "ext-wait", "success": "ext-win", "error": "ext-lose"
            },
            "click": ["ext-click"],
            "impact": ["ext-bump"],
            "whisper": ["ext-think"]
        }
    }


def write_evidence(atlas, out_dir):
    from PIL import Image
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    names = list(atlas.actions.keys())
    rows_html = []
    for aid in names:
        slots = atlas.actions[aid]
        strip = Image.new("RGBA", (len(slots) * (CW + 8), CH), (24, 24, 28, 255))
        for i, slot in enumerate(slots):
            r, c = slot[0], slot[1]
            cell = atlas.cells[(r, c)]
            strip.paste(cell, (i * (CW + 8), 0))
        strip.save(out / (aid + ".png"))
        frames = " ".join("[%d,%d]%dms" % (r, c, ms) for (r, c, ms) in slots)
        rows_html.append(
            "<tr><td>%s</td><td><img src=\"%s.png\"></td><td>%s</td></tr>" % (aid, aid, frames))
    html = ("<!doctype html><meta charset=utf-8><title>smart-pet anim ext contact sheets</title>"
            "<style>body{background:#151519;color:#ddd;font-family:monospace}td{padding:6px;border-bottom:1px solid #333}</style>"
            "<h1>智谱娘 · 小谱 专属扩展动画联系表</h1><table>" + "".join(rows_html) + "</table>")
    (out / "preview.html").write_text(html, encoding="utf-8")
    return out


def emit_cjs(png_bytes, sidecar, zip_sha):
    b64 = base64.b64encode(png_bytes).decode("ascii")
    sc_json = json.dumps(sidecar, ensure_ascii=True, separators=(",", ":"))
    header = (
        "/* 15-anim-ext-asset.cjs —— 智谱娘专属扩展动画字节（specs/smart-pet-animations.md §8）。\n"
        " * 由 scripts/build_pet_anim_ext.py 从 07-builtin-asset 内嵌图集程序化派生（同一角色、同锚点、\n"
        " * 原创逐像素道具）；授权：维护者本人的二创并确认衍生分发授权，见 THIRD_PARTY_NOTICES.md\n"
        " * 「智谱娘 · 小谱」节 2026-12-03 追加说明。产物提交入库，脚本只按需重跑（不做构建期重生成）。\n"
        " * 字节完整性由加载时 SHA-256 钉死：图集 PET_ANIM_EXT_ASSET_SHA256、sidecar\n"
        " * PET_ANIM_EXT_SIDECAR_SHA256、绑定包指纹 PET_ANIM_EXT_PACKAGE_SHA256（同键换包不套用旧扩展）。 */\n"
    )
    body = (
        header
        + "const PET_ANIM_EXT_ASSET_B64 =\n  \"" + b64 + "\";\n"
        + "const PET_ANIM_EXT_SIDECAR_JSON =\n  \"" + sc_json.replace("\"", "\\\"") + "\";\n"
        + "const PET_ANIM_EXT_ASSET_SHA256 = \"" + hashlib.sha256(png_bytes).hexdigest() + "\";\n"
        + "const PET_ANIM_EXT_SIDECAR_SHA256 = \"" + hashlib.sha256(sc_json.encode("utf-8")).hexdigest() + "\";\n"
        + "const PET_ANIM_EXT_PACKAGE_SHA256 = \"" + zip_sha + "\";\n"
        + "const PET_ANIM_EXT_PETKEY = \"local-glm-girl\";\n"
    )
    return body


def main(argv=None):
    ap = argparse.ArgumentParser(prog="build_pet_anim_ext.py")
    ap.add_argument("--emit", action="store_true", help="写 src/pet/15-anim-ext-asset.cjs")
    ap.add_argument("--check", action="store_true", help="核对已提交 15 分片与重生成结果一致")
    ap.add_argument("--evidence", metavar="DIR", default=None, help="联系表 PNG 与 preview.html 输出目录")
    args = ap.parse_args(argv)

    from PIL import Image

    zip_raw, atlas_raw, manifest = _load_builtin_atlas()
    zip_sha = hashlib.sha256(zip_raw).hexdigest()
    base = Image.open(io.BytesIO(atlas_raw)).convert("RGBA")
    if base.size != (1536, 2288):
        raise SystemExit("内置图集尺寸异常: %r" % (base.size,))

    atlas = build_all(base)
    png = compose(atlas)
    buf = io.BytesIO()
    png.save(buf, format="WEBP", lossless=True, method=6)
    webp = buf.getvalue()
    if Image.open(io.BytesIO(webp)).convert("RGBA").tobytes() != png.tobytes():
        raise SystemExit("无损 WebP 往返不一致，拒绝产出")

    sc = sidecar_of(webp)
    sc["requirePackage"]["sha256"] = zip_sha
    sc["atlas"]["sha256"] = hashlib.sha256(webp).hexdigest()
    # 规格 §2.2：action → {"frames": [[row,col,ms]...]}
    sc["actions"] = {aid: {"frames": frames} for aid, frames in atlas.actions.items()}

    if args.evidence:
        write_evidence(atlas, args.evidence)

    body = emit_cjs(webp, sc, zip_sha)
    if args.check:
        if not EMIT_PATH.exists():
            raise SystemExit("--check: 尚无 %s，先 --emit 提交一次" % EMIT_PATH)
        want = body
        have = EMIT_PATH.read_text(encoding="utf-8")
        if have != want:
            raise SystemExit("--check: 15 分片与重生成结果不一致（图集/帧表/指纹漂移），需重跑 --emit")
        print("build_pet_anim_ext: --check 一致（%d bytes webp, %d actions）" % (len(webp), len(atlas.actions)))
        return 0
    if args.emit:
        EMIT_PATH.write_text(body, encoding="utf-8")
        print("build_pet_anim_ext: 已写 %s（webp %d bytes, actions %d）"
              % (EMIT_PATH, len(webp), len(atlas.actions)))
    else:
        print("build_pet_anim_ext: dry-run（webp %d bytes, actions %d）；--emit 落盘 / --evidence 导出联系表"
              % (len(webp), len(atlas.actions)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
