#!/usr/bin/env python3
"""build_contact_qr.py —— 「联系与支持」弹窗「领红包」卡二维码资产的唯一生成器。

数据源唯一：本文件的 ALIPAY_REDPACKET_PAYLOAD（支付宝扫码领红包活动的二维码原始数据，30 个 ASCII
字符；不是 URL——禁止加协议前缀、改大小写、URL 编码、Base64 或任何改写）。活动码更换时只改这一处
并重跑：

    python3 -B scripts/build_contact_qr.py            # 重生成并写回分片 redpacket 条目与矢量源
    python3 -B scripts/build_contact_qr.py --check    # 只校验：分片内嵌像素与矢量源是否等于当前生成结果

产物（纯标准库、离线、确定性）：
- src/overlay/05-contact-support-assets.js 的 redpacket 条目（三张 980×980 PNG data URI）：
  artDark（深色主题：珊瑚色模块、透明底反色极性）、artLight（浅色主题：深红模块、透明底）、
  standard（白底黑白标准码：点击放大预览用，也是艺术码加载失败时的降级资源）。
  联系（contact）/打赏（support）两个既有条目本工具不读不写。
- docs/contact/qr/redpacket-{art-dark,art-light,standard}.svg：矢量源，不进运行时，供审阅与重绘。

几何沿用既有两张艺术码的同一设计系统：Version 6（41×41 模块）、纠错 H、每侧 4 模块静区、980px
（每模块 20px）、透明底单色艺术码＋居中线性图标（中心掏空 7×7 模块）。掩码按标准罚分自动择优。
标准码不带图标、不掏空。

契约与验证（两条线独立，互不替代）：
- 字节身份：嵌入后的 PNG SHA-256 钉在 tests/test_contact_qr_assets.py::MANIFEST_SHA256；
  本工具 --check 与测试按解码后的像素比对（PNG 压缩字节随 zlib 实现可能不同，像素与颜色是契约）。
- 内容可扫：python3 -B scripts/verify_qr_payloads.py（Apple Vision 离线解码，逐字符比对 payload）。
  支付宝客户端实扫属运行时验收，离线解码不等于实机可领。
"""
import argparse
import base64
import math
import re
import struct
import sys
import zlib
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SHARD = REPO / "src" / "overlay" / "05-contact-support-assets.js"
ICON_SHARD = REPO / "src" / "overlay" / "00-ui-a-tokens-and-icons.js"
SVG_DIR = REPO / "docs" / "contact" / "qr"

# ---------------------------------------------------------------------------
# 唯一数据源
# ---------------------------------------------------------------------------
ALIPAY_REDPACKET_PAYLOAD = "4VMd19616971pnw1v3hhi7tyr46ZiD"

VERSION = 6                       # 41×41 模块：与既有两张艺术码同版本、同视觉密度
EC_LEVEL = "H"                    # v6-H 字节容量 58，30 字节富余；中心图标掏空靠它兜底
MODULE_PX = 20                    # 980 / 49
QUIET = 4                         # 静区模块数（每侧）
HOLE = 7                          # 中心掏空边长（模块）：7/41≈17%，居中
LOGO_BOX_MODULES = 5.6            # 图标外框边长（模块）：5.6/41≈13.7%
LOGO_STROKE = 1.7                 # 24×24 视窗内的描边宽度（与 zuIcon 工厂一致）

# 深色主题反色极性（浅模块/深底）；浅色主题正常极性（深模块/浅底）
ART_DARK_RGB = (0xFF, 0x8C, 0x83)
ART_LIGHT_RGB = (0xB8, 0x32, 0x32)

# 红包线性图标（24×24 视窗）：与 ZU_ICONS.redpacket 是同一份几何（tests 逐字核对）。
# 封口弧线被中心印章圆打断：弧线取整条二次曲线在 x∈[4, GAP[0]] 与 [GAP[1], 20] 的两段。
LOGO_BODY = (4, 3, 16, 18, 3)                     # x, y, w, h, rx
LOGO_SEAL = (12, 11.4, 2.3)                       # cx, cy, r
LOGO_FLAP = ((4, 8.5), (12, 15), (20, 8.5))       # 二次曲线 P0, P1, P2
LOGO_FLAP_GAP = (9, 15)                           # 弧线让位给印章的 x 区间


# ---------------------------------------------------------------------------
# QR 编码（ISO/IEC 18004：字节模式，按版本 6 的块结构）
# ---------------------------------------------------------------------------
_EXP = [0] * 512
_LOG = [0] * 256
_x = 1
for _i in range(255):
    _EXP[_i] = _x
    _LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D                              # 本原多项式 x^8+x^4+x^3+x^2+1
for _i in range(255, 512):
    _EXP[_i] = _EXP[_i - 255]

# v6 各纠错级的 (块数, 每块数据码字, 每块纠错码字)
V6_BLOCKS = {"L": (2, 68, 18), "M": (4, 54, 16), "Q": (4, 19, 24), "H": (4, 15, 28)}
EC_FORMAT_BITS = {"L": 1, "M": 0, "Q": 3, "H": 2}
ALIGN_CENTERS = [6, 34]                          # v6 校正图形中心坐标
REMAINDER_BITS = 7                               # v2–v6 的余余位

MASKS = (
    lambda x, y: (x + y) % 2 == 0,
    lambda x, y: y % 2 == 0,
    lambda x, y: x % 3 == 0,
    lambda x, y: (x + y) % 3 == 0,
    lambda x, y: (x // 3 + y // 2) % 2 == 0,
    lambda x, y: (x * y) % 2 + (x * y) % 3 == 0,
    lambda x, y: ((x * y) % 2 + (x * y) % 3) % 2 == 0,
    lambda x, y: ((x + y) % 2 + (x * y) % 3) % 2 == 0,
)


def _gf_mul(a, b):
    if a == 0 or b == 0:
        return 0
    return _EXP[_LOG[a] + _LOG[b]]


def _rs_encode(data, nsym):
    """Reed–Solomon 纠错码字（GF(256)，生成多项式最高次项系数为 1）。"""
    gen = [1]
    for i in range(nsym):
        nxt = [0] * (len(gen) + 1)
        for j, c in enumerate(gen):
            nxt[j] ^= c
            nxt[j + 1] ^= _gf_mul(c, _EXP[i])
        gen = nxt
    res = bytearray(data) + bytearray(nsym)
    for i in range(len(data)):
        coef = res[i]
        if coef:
            for j in range(1, len(gen)):
                res[i + j] ^= _gf_mul(gen[j], coef)
    return bytes(res[len(data):])


def build_codewords(payload, ec):
    """比特流（模式＋计数＋数据＋终止符＋填充字节）→ 分块 RS → 交织成 172 个码字。"""
    nblocks, ndata, nsym = V6_BLOCKS[ec]
    cap_bits = nblocks * ndata * 8
    data = payload.encode("utf-8")
    bits = []

    def put(val, n):
        for k in range(n - 1, -1, -1):
            bits.append((val >> k) & 1)

    put(0b0100, 4)                                # 字节模式
    put(len(data), 8)
    for b in data:
        put(b, 8)
    if len(bits) + 4 > cap_bits:
        raise SystemExit("payload 超 v6-%s 字节容量（%d 字节放不进 %d 比特）" % (ec, len(data), cap_bits))
    put(0, 4)                                     # 终止符
    put(0, (-len(bits)) % 8)                      # 字节对齐
    pad = (0xEC, 0x11)
    i = 0
    while len(bits) < cap_bits:
        put(pad[i % 2], 8)
        i += 1
    stream = bytes(sum(bits[j + k] << (7 - k) for k in range(8))
                   for j in range(0, cap_bits, 8))
    blocks = [stream[b * ndata:(b + 1) * ndata] for b in range(nblocks)]
    ecs = [_rs_encode(bl, nsym) for bl in blocks]
    out = bytearray()
    for j in range(ndata):                        # 数据码字交织
        for bl in blocks:
            out.append(bl[j])
    for j in range(nsym):                         # 纠错码字交织
        for e in ecs:
            out.append(e[j])
    return bytes(out)


class Matrix:
    """41×41 模块矩阵：m[y][x]=True 为深色；fn[y][x]=True 为功能图形（不放数据）。"""

    def __init__(self, version):
        self.version = version
        self.n = 17 + 4 * version
        n = self.n
        self.m = [[False] * n for _ in range(n)]
        self.fn = [[False] * n for _ in range(n)]
        self._functions()

    def _set(self, x, y, dark):
        self.m[y][x] = dark
        self.fn[y][x] = True

    def _functions(self):
        n = self.n
        for cx, cy in ((0, 0), (n - 7, 0), (0, n - 7)):      # 定位图形＋分隔符
            for dy in range(-1, 8):
                for dx in range(-1, 8):
                    x, y = cx + dx, cy + dy
                    if not (0 <= x < n and 0 <= y < n):
                        continue
                    dark = ((0 <= dx <= 6 and dy in (0, 6)) or (0 <= dy <= 6 and dx in (0, 6))
                            or (2 <= dx <= 4 and 2 <= dy <= 4))
                    self._set(x, y, dark)
        for i in range(8, n - 8):                            # 时序图形
            self._set(i, 6, i % 2 == 0)
            self._set(6, i, i % 2 == 0)
        last = ALIGN_CENTERS[-1]
        for cy in ALIGN_CENTERS:                             # 校正图形（跳过与定位图形重叠的三个角）
            for cx in ALIGN_CENTERS:
                if (cx, cy) in ((6, 6), (6, last), (last, 6)):
                    continue
                for dy in range(-2, 3):
                    for dx in range(-2, 3):
                        self._set(cx + dx, cy + dy, max(abs(dx), abs(dy)) != 1)
        for i in range(9):                                   # 格式信息保留位（两份副本）
            if not self.fn[i][8]:
                self._set(8, i, False)
            if not self.fn[8][i]:
                self._set(i, 8, False)
        for i in range(8):
            if not self.fn[8][n - 1 - i]:
                self._set(n - 1 - i, 8, False)
            if not self.fn[n - 1 - i][8]:
                self._set(8, n - 1 - i, False)

    def place_data(self, codewords):
        """数据位自右下角起按两列一条蛇形填入非功能模块；数据位用尽后的余余位填浅色。"""
        n = self.n
        bits = []
        for b in codewords:
            for k in range(7, -1, -1):
                bits.append((b >> k) & 1)
        i = 0
        right = n - 1
        while right >= 1:
            if right == 6:                         # 跳过时序列
                right = 5
            upward = ((right + 1) & 2) == 0
            for vert in range(n):
                for j in range(2):
                    x = right - j
                    y = (n - 1 - vert) if upward else vert
                    if not self.fn[y][x]:
                        self.m[y][x] = i < len(bits) and bits[i] == 1
                        i += 1
            right -= 2
        if i - len(bits) != REMAINDER_BITS:
            raise SystemExit("余余位数异常：%d" % (i - len(bits)))

    def apply_mask(self, mask):
        n = self.n
        f = MASKS[mask]
        for y in range(n):
            row = self.m[y]
            fn_row = self.fn[y]
            for x in range(n):
                if not fn_row[x] and f(x, y):
                    row[x] = not row[x]

    def draw_format(self, mask, ec):
        """格式信息（BCH(15,5)＋掩码图形 0x5412）：按标准坐标写两份副本并恢复固定深色模块。"""
        data = EC_FORMAT_BITS[ec] << 3 | mask
        rem = data
        for _ in range(10):
            rem = (rem << 1) ^ ((rem >> 9) * 0x537)
        bits = (data << 10 | rem) ^ 0x5412
        n = self.n
        for i in range(6):                         # 第一份：定位图形周围
            self._set(8, i, (bits >> i) & 1 == 1)
        self._set(8, 7, (bits >> 6) & 1 == 1)
        self._set(8, 8, (bits >> 7) & 1 == 1)
        self._set(7, 8, (bits >> 8) & 1 == 1)
        for i in range(9, 15):
            self._set(14 - i, 8, (bits >> i) & 1 == 1)
        for i in range(8):                         # 第二份：对角
            self._set(n - 1 - i, 8, (bits >> i) & 1 == 1)
        for i in range(8, 15):
            self._set(8, n - 15 + i, (bits >> i) & 1 == 1)
        self._set(8, n - 8, True)                  # 固定深色模块

    def copy(self):
        c = Matrix.__new__(Matrix)
        c.version, c.n = self.version, self.n
        c.m = [row[:] for row in self.m]
        c.fn = self.fn
        return c

    def penalty(self):
        """四条罚分规则 N1–N4（行、列各扫一遍）。"""
        n = self.n
        m = self.m
        score = 0
        lines = [row[:] for row in m] + [[m[y][x] for y in range(n)] for x in range(n)]
        for line in lines:
            run = 1
            for i in range(1, n + 1):
                if i < n and line[i] == line[i - 1]:
                    run += 1
                else:
                    if run >= 5:                   # N1：连续同色 ≥5
                        score += 3 + (run - 5)
                    run = 1
            for i in range(n - 10):               # N3：1:1:3:1:1 定位样图形
                if line[i:i + 7] == [True, False, True, True, True, False, True]:
                    if i >= 4 and not any(line[i - 4:i]):
                        score += 40
                    if line[i + 7:i + 11] == [False] * 4:
                        score += 40
        for y in range(n - 1):                     # N2：2×2 同色块
            for x in range(n - 1):
                v = m[y][x]
                if m[y][x + 1] == v and m[y + 1][x] == v and m[y + 1][x + 1] == v:
                    score += 3
        dark = sum(sum(row) for row in m)
        total = n * n
        dev = abs(dark * 20 - total * 10)          # N4：深色占比偏离 50%
        score += ((dev + total - 1) // total - 1) * 10
        return score


def encode_matrix(payload, ec=EC_LEVEL):
    """返回 (最优掩码的矩阵, 各掩码罚分表)。"""
    base = Matrix(VERSION)
    base.place_data(build_codewords(payload, ec))
    scores = {}
    for mask in range(8):
        cand = base.copy()
        cand.apply_mask(mask)
        cand.draw_format(mask, ec)
        scores[mask] = cand.penalty()
    best = min(scores, key=lambda k: (scores[k], k))
    final = base.copy()
    final.apply_mask(best)
    final.draw_format(best, ec)
    return final, scores


# ---------------------------------------------------------------------------
# 中心图标：几何 → SVG 片段 / 抗锯齿覆盖率
# ---------------------------------------------------------------------------
def _num(v):
    s = "%.4f" % v
    return s.rstrip("0").rstrip(".") if "." in s else s


def flap_segments():
    """封口弧线的两段：左段 x∈[P0.x, GAP[0]]，右段 x∈[GAP[1], P2.x]，各为 (起点, 控制点, 终点)。"""
    p0, p1, p2 = LOGO_FLAP
    span = p2[0] - p0[0]
    pts = []
    for x_a, x_b in ((p0[0], LOGO_FLAP_GAP[0]), (LOGO_FLAP_GAP[1], p2[0])):
        ta, tb = (x_a - p0[0]) / span, (x_b - p0[0]) / span

        def at(t):
            return ((1 - t) * (1 - t) * p0[0] + 2 * (1 - t) * t * p1[0] + t * t * p2[0],
                    (1 - t) * (1 - t) * p0[1] + 2 * (1 - t) * t * p1[1] + t * t * p2[1])

        # de Casteljau：子曲线 [ta, tb] 的控制点
        ctrl = ((1 - ta) * (1 - tb) * p0[0] + ((1 - ta) * tb + (1 - tb) * ta) * p1[0] + ta * tb * p2[0],
                (1 - ta) * (1 - tb) * p0[1] + ((1 - ta) * tb + (1 - tb) * ta) * p1[1] + ta * tb * p2[1])
        pts.append((at(ta), ctrl, at(tb)))
    return pts


# 让位给印章的两段封口弧线（左段 x∈[4,9]、右段 x∈[15,20]），各为 (起点, 控制点, 终点)——
# SVG 片段与光栅覆盖率都只用这两段：印章内腔不穿弧线
FLAP_SEGMENTS = flap_segments()


def logo_svg_inner():
    """与 ZU_ICONS.redpacket 逐字相同的 24×24 内部片段（描边属性由 zuIcon 工厂给）。"""
    x, y, w, h, rx = LOGO_BODY
    cx, cy, r = LOGO_SEAL
    (a, ca, b), (c, cc, d) = FLAP_SEGMENTS

    def seg(start, ctrl, end):
        return "M%s %sq%s %s %s %s" % (_num(start[0]), _num(start[1]), _num(ctrl[0] - start[0]),
                                      _num(ctrl[1] - start[1]), _num(end[0] - start[0]), _num(end[1] - start[1]))
    return ('<rect x="%s" y="%s" width="%s" height="%s" rx="%s"/>'
            '<path d="%s%s"/>'
            '<circle cx="%s" cy="%s" r="%s"/>' % (
                _num(x), _num(y), _num(w), _num(h), _num(rx),
                seg(a, ca, b), seg(c, cc, d), _num(cx), _num(cy), _num(r)))


def _logo_coverage(x, y, hw):
    """点 (x, y)（24×24 视窗坐标）是否落在描边内；hw=描边半宽。"""
    bx, by, bw, bh, brx = LOGO_BODY
    qx = abs(x - (bx + bw / 2)) - (bw / 2 - brx)
    qy = abs(y - (by + bh / 2)) - (bh / 2 - brx)
    if abs(min(max(qx, qy), 0) + math.hypot(max(qx, 0), max(qy, 0)) - brx) <= hw:
        return True                               # 红包身（圆角矩形描边）
    cx, cy, r = LOGO_SEAL
    if abs(math.hypot(x - cx, y - cy) - r) <= hw:
        return True                               # 印章圆
    p0, p1, p2 = LOGO_FLAP
    for start, _ctrl, end in FLAP_SEGMENTS:      # 封口弧线两段：各自 x 区间内按 y=f(x) 的一阶距离近似＋两端圆帽
        if start[0] <= x <= end[0]:
            t = (x - p0[0]) / (p2[0] - p0[0])
            fy = (1 - t) * (1 - t) * p0[1] + 2 * (1 - t) * t * p1[1] + t * t * p2[1]
            slope = 2 * (1 - 2 * t) * (p1[1] - p0[1]) / (p2[0] - p0[0])
            if abs(y - fy) / math.sqrt(1 + slope * slope) <= hw:
                return True
        if math.hypot(x - start[0], y - start[1]) <= hw or math.hypot(x - end[0], y - end[1]) <= hw:
            return True
    return False


def render_logo_alpha(box_px, ss=8):
    """图标区域的 alpha 位图（box_px×box_px，0–255）：ss×ss 超采样覆盖率，仅算外框内像素。"""
    scale = box_px / 24.0                         # 每视窗单位的像素数
    hw = LOGO_STROKE / 2
    out = bytearray(box_px * box_px)
    step = 1.0 / (scale * ss)
    origin = (24.0 - box_px / scale) / 2          # 视窗坐标原点（外框居中于 24×24）
    for py in range(box_px):
        for px in range(box_px):
            hit = 0
            for sy in range(ss):
                y = origin + (py * ss + sy + 0.5) * step
                for sx in range(ss):
                    x = origin + (px * ss + sx + 0.5) * step
                    if _logo_coverage(x, y, hw):
                        hit += 1
            if hit:
                out[py * box_px + px] = int(round(hit * 255 / (ss * ss)))
    return out


# ---------------------------------------------------------------------------
# 点阵 → PNG（标准库）/ SVG
# ---------------------------------------------------------------------------
def solid_flags(matrix, hole):
    """逐模块的实心标记（n×n）：hole=True 时中心 HOLE×HOLE 区域掏空给图标。"""
    n = matrix.n
    h0 = (n - HOLE) // 2
    return [[bool(matrix.m[y][x]) and not (hole and h0 <= x < h0 + HOLE and h0 <= y < h0 + HOLE)
             for x in range(n)] for y in range(n)]


def _pixel_plane(flags, on=b"\x01"):
    """模块标记平面 → 像素平面 bytes（每模块 MODULE_PX 见方，四周 QUIET 模块静区为 0）。"""
    n = len(flags)
    size = (n + 2 * QUIET) * MODULE_PX
    quiet = b"\x00" * (QUIET * MODULE_PX)
    blank = b"\x00" * size
    out = [blank] * (QUIET * MODULE_PX)
    for y in range(n):
        row = b"".join((on if flags[y][x] else b"\x00") * MODULE_PX for x in range(n))
        out.extend([quiet + row + quiet] * MODULE_PX)
    out.extend([blank] * (QUIET * MODULE_PX))
    return b"".join(out), size


def art_planes(matrix):
    """艺术码的 alpha 平面（0–255）：实心模块不透明，中心掏空区叠入图标覆盖率。返回 (alpha, size)。"""
    size = (matrix.n + 2 * QUIET) * MODULE_PX
    alpha = bytearray(_pixel_plane(solid_flags(matrix, hole=True), b"\xff")[0])
    box_px = int(round(LOGO_BOX_MODULES * MODULE_PX))
    box0 = int(round((size - box_px) / 2.0))
    logo = render_logo_alpha(box_px)
    for ly in range(box_px):
        base = (box0 + ly) * size + box0
        alpha[base: base + box_px] = logo[ly * box_px:(ly + 1) * box_px]
    return bytes(alpha), size


def _png_chunk(tag, body):
    return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body) & 0xFFFFFFFF)


def encode_palette_png(size, alpha, rgb):
    """调色板 PNG（color type 3＋tRNS）：同一颜色的不同透明度各占一个调色板项——与既有艺术码同格式。"""
    levels = sorted(set(alpha))
    index = {a: i for i, a in enumerate(levels)}
    raw = bytearray()
    for y in range(size):
        raw.append(0)                             # filter 0
        raw.extend(map(index.__getitem__, alpha[y * size:(y + 1) * size]))
    return (b"\x89PNG\r\n\x1a\n"
            + _png_chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 3, 0, 0, 0))
            + _png_chunk(b"PLTE", bytes(rgb) * len(levels))
            + _png_chunk(b"tRNS", bytes(levels))
            + _png_chunk(b"IDAT", zlib.compress(bytes(raw), 9))
            + _png_chunk(b"IEND", b""))


def encode_gray1_png(size, dark):
    """1 位灰度 PNG（color type 0）：0=黑（深色模块），1=白——与既有标准码同格式。"""
    row_bytes = (size + 7) // 8
    raw = bytearray()
    for y in range(size):
        raw.append(0)
        out = bytearray(b"\xff" * row_bytes)        # 缺省白，深色模块清 0
        row = dark[y * size:(y + 1) * size]
        for x in range(size):
            if row[x]:
                out[x >> 3] &= ~(0x80 >> (x & 7)) & 0xFF
        raw.extend(out)
    return (b"\x89PNG\r\n\x1a\n"
            + _png_chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 1, 0, 0, 0, 0))
            + _png_chunk(b"IDAT", zlib.compress(bytes(raw), 9))
            + _png_chunk(b"IEND", b""))


def _hex(rgb):
    return "#%02x%02x%02x" % rgb


def _module_path(flags):
    """实心模块合并成逐行横条的单条 path（M x y h w v 20 h -w z），供 SVG 用。"""
    parts = []
    for y, row in enumerate(flags):
        x = 0
        while x < len(row):
            if not row[x]:
                x += 1
                continue
            x0 = x
            while x < len(row) and row[x]:
                x += 1
            w = (x - x0) * MODULE_PX
            parts.append("M%d %dh%dv%dh-%dz" % ((QUIET + x0) * MODULE_PX, (QUIET + y) * MODULE_PX, w, MODULE_PX, w))
    return "".join(parts)


def build_svg(flags, rgb, with_logo):
    """矢量源：模块 path 用 crispEdges（单条合并 path），图标保持抗锯齿；标准码带白底、无图标。"""
    size = (len(flags) + 2 * QUIET) * MODULE_PX
    out = ['<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d">' % (size, size, size, size)]
    color = _hex(rgb)
    if not with_logo:
        out.append('<rect width="%d" height="%d" fill="#ffffff"/>' % (size, size))
    out.append('<path fill="%s" shape-rendering="crispEdges" d="%s"/>' % (color, _module_path(flags)))
    if with_logo:
        box_px = int(round(LOGO_BOX_MODULES * MODULE_PX))
        box0 = _num((size - box_px) / 2.0)
        out.append('<g transform="translate(%s %s) scale(%s)" fill="none" stroke="%s" stroke-width="%s" '
                   'stroke-linecap="round" stroke-linejoin="round">%s</g>'
                   % (box0, box0, _num(box_px / 24.0), color, _num(LOGO_STROKE), logo_svg_inner()))
    out.append("</svg>")
    return "\n".join(out) + "\n"


def generate():
    """返回 ({PNG 文件名: 字节}, {SVG 文件名: 文本}, (矩阵, 各掩码罚分表))。"""
    matrix, scores = encode_matrix(ALIPAY_REDPACKET_PAYLOAD)
    art_flags, std_flags = solid_flags(matrix, True), solid_flags(matrix, False)
    alpha, size = art_planes(matrix)
    dark_plane, _ = _pixel_plane(std_flags)
    pngs = {
        "redpacket-art-dark.png": encode_palette_png(size, alpha, ART_DARK_RGB),
        "redpacket-art-light.png": encode_palette_png(size, alpha, ART_LIGHT_RGB),
        "redpacket-standard.png": encode_gray1_png(size, dark_plane),
    }
    svgs = {
        "redpacket-art-dark.svg": build_svg(art_flags, ART_DARK_RGB, True),
        "redpacket-art-light.svg": build_svg(art_flags, ART_LIGHT_RGB, True),
        "redpacket-standard.svg": build_svg(std_flags, (0, 0, 0), False),
    }
    return pngs, svgs, (matrix, scores)


# ---------------------------------------------------------------------------
# 分片读写
# ---------------------------------------------------------------------------
ENTRY_RE = re.compile(
    r"  redpacket: \{\n"
    r"    artDark: \"[^\"]+\",\n"
    r"    artLight: \"[^\"]+\",\n"
    r"    standard: \"[^\"]+\"\n"
    r"  \}", re.S)


def _entry_text(pngs):
    uri = lambda name: "data:image/png;base64," + base64.b64encode(pngs[name]).decode("ascii")
    return ("  redpacket: {\n"
            "    artDark: \"%s\",\n"
            "    artLight: \"%s\",\n"
            "    standard: \"%s\"\n"
            "  }" % (uri("redpacket-art-dark.png"), uri("redpacket-art-light.png"), uri("redpacket-standard.png")))


def write_shard(pngs):
    text = SHARD.read_text(encoding="utf-8")
    entry = _entry_text(pngs)
    if ENTRY_RE.search(text):
        new = ENTRY_RE.sub(lambda _m: entry, text, count=1)
    else:
        anchor = "  }\n};"
        if text.count(anchor) != 1:
            raise SystemExit("分片结构不符：找不到唯一的收尾锚点")
        new = text.replace(anchor, "  },\n" + entry + "\n};")
    if new != text:
        SHARD.write_text(new, encoding="utf-8", newline="\n")
    return new != text


def write_svgs(svgs):
    SVG_DIR.mkdir(parents=True, exist_ok=True)
    changed = []
    for name, text in svgs.items():
        p = SVG_DIR / name
        if not p.exists() or p.read_text(encoding="utf-8") != text:
            p.write_text(text, encoding="utf-8", newline="\n")
            changed.append(name)
    return changed


def check():
    """分片内嵌像素与矢量源是否等于当前生成结果；返回 (ok, 说明列表)。"""
    sys.path.insert(0, str(REPO / "scripts"))
    import verify_qr_payloads as vqp             # 复用仓库的纯标准库 PNG 解码器
    pngs, svgs, _info = generate()
    problems = []
    text = SHARD.read_text(encoding="utf-8")
    found = vqp.SHARD_RE.finditer(text) if hasattr(vqp, "SHARD_RE") else []
    embedded = {}
    for m in found:
        if m.group(1) != "redpacket":
            continue
        for style, uri in zip(("artDark", "artLight", "standard"), m.groups()[1:]):
            embedded[style] = base64.b64decode(uri.split(",", 1)[1])
    if sorted(embedded) != ["artDark", "artLight", "standard"]:
        return False, ["分片缺少 redpacket 条目或不完整"]
    names = {"artDark": "redpacket-art-dark.png", "artLight": "redpacket-art-light.png", "standard": "redpacket-standard.png"}
    for style, name in names.items():
        want = vqp.decode_png_planes(embedded[style])
        got = vqp.decode_png_planes(pngs[name])
        if any(want[k] != got[k] for k in ("w", "h", "r", "g", "b", "a")):
            problems.append("%s 像素与当前生成结果不一致" % name)
    for name, svg in svgs.items():
        p = SVG_DIR / name
        if not p.exists() or p.read_text(encoding="utf-8") != svg:
            problems.append("%s 与当前生成结果不一致" % (p.relative_to(REPO) if REPO in p.parents else p))
    return not problems, problems


def main(argv=None):
    parser = argparse.ArgumentParser(description="「领红包」卡二维码资产生成器（唯一数据源：本文件的 ALIPAY_REDPACKET_PAYLOAD）")
    parser.add_argument("--check", action="store_true", help="只校验分片与矢量源是否等于当前生成结果（不写文件）")
    args = parser.parse_args(argv)
    if args.check:
        ok, problems = check()
        for line in problems:
            print("DRIFT: %s" % line)
        print("OK" if ok else "FAIL")
        return 0 if ok else 1
    pngs, svgs, (matrix, scores) = generate()
    shard_changed = write_shard(pngs)
    svg_changed = write_svgs(svgs)
    mask = min(scores, key=lambda k: (scores[k], k))
    print("payload=%d 字节  version=%d  ec=%s  mask=%d  罚分=%s" % (
        len(ALIPAY_REDPACKET_PAYLOAD.encode("utf-8")), VERSION, EC_LEVEL, mask,
        " ".join("%d:%d" % (k, scores[k]) for k in sorted(scores))))
    for name in sorted(pngs):
        print("  %-26s %6d 字节" % (name, len(pngs[name])))
    print("分片：%s" % ("已写回 redpacket 条目" if shard_changed else "redpacket 条目已是最新"))
    print("矢量源：%s" % ("、".join(svg_changed) if svg_changed else "已是最新"))
    print("后续：python3 -B scripts/verify_qr_payloads.py 做离线解码验收；"
          "若 PNG 字节变化，同步更新 tests/test_contact_qr_assets.py::MANIFEST_SHA256。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
