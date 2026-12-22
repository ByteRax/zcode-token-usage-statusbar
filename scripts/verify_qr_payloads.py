#!/usr/bin/env python3
"""verify_qr_payloads.py —— 「联系与支持」二维码离线解码验收（Build Safety 2.2 R07）。

只做离线像素解码（macOS Apple Vision，经 osascript JXA 的 VNDetectBarcodesRequest），
绝不访问 payload 指向的任何 URL。证据分两条线，分开陈述、互不替代：
1. 字节身份：SHA-256（tests/test_contact_qr_assets.py::MANIFEST_SHA256 已钉）；
2. 内容可扫性：本工具解码出的 payload 逐图等于权威常量。

矩阵（9 图 × 合成变体 = 105 次解码，63 个进门禁，口径见下）：
- 已提交资产：src/overlay/05-contact-support-assets.js 内嵌 9 张 980×980 PNG（联系 / 打赏 /
  领红包 × 深浅艺术码 + 各自黑白标准码；v864 起三卡）。展示尺寸没有提交文件，它们是 CSS 展示框
  宽度（specs/contact-support.md）。
- 背景合成：深色 rgb(33,36,44)＝06-instance-dom-and-styles.js 弹窗底 #13161e 叠卡片
  rgba(255,255,255,.06) 折算；浅色 rgb(242,244,247)＝宿主浅色表面令牌的代表性近似
  （令牌随宿主，仓库无固定值）。合成顺序＝先合成后缩放（同浏览器合成模型）。
- 缩放档：980 原图；320＝放大预览边长（DPR 1）；196/392/588＝卡片展示框 × DPR 1/2/3；
  176/160＝窄容器降档时的展示框（DPR 1）。面积平均近似浏览器缩放。
- 门禁口径：只对运行时真实配对判 PASS/FAIL——深色主题 artDark / 浅色主题 artLight
  （09-instance-settings-and-notes.js `themeDark ? artDark : artLight`）、standard 两种
  主题都可用（不透明白底，合成是可证 no-op，只跑原图＋各档缩放）。交叉配对（深码×浅底、
  浅码×深底）运行时不存在，结果仅 INFO 报告，不进门禁。

运行时验收项（本工具不覆盖，不得视为已验）：微信/支付宝实机扫码（specs/contact-support.md §5 口径）、
保存/导出图片到未知底色、浏览器真实缩放算法（mipmap＋双线性）、透明区与真实卡片背景的
混合（backdrop-filter、半透明底叠加宿主内容）——工具输出与测试 docstring 均如实列明。

依赖：纯标准库＋系统 osascript；不引入任何第三方包。
用法：python3 -B scripts/verify_qr_payloads.py [--json] [--shard PATH]
退出码：0 全部门禁 PASS；1 门禁 FAIL；2 用法/内部错误；3 解码器不可用（NOT RUN）。
"""
import argparse
import ast
import base64
import json
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SHARD = REPO / "src" / "overlay" / "05-contact-support-assets.js"
SPEC = REPO / "specs" / "contact-support.md"
TEST_FILE = REPO / "tests" / "test_contact_qr_assets.py"

# 与 tests/test_contact_qr_assets.py::SHARD_RE 保持同一正则（改动需两侧同步）。
SHARD_RE = re.compile(
    r"(contact|support|redpacket): \{\s*artDark: \"([^\"]+)\",\s*"
    r"artLight: \"([^\"]+)\",\s*standard: \"([^\"]+)\"\s*\}",
    re.S,
)

# 运行时展示框：卡片 196 CSS px（窄容器降档 176/160）、放大预览 320；980 为提交原图。
SIZES = (980, 588, 392, 320, 196, 176, 160)   # 980=原图，588/392/196=卡片 × DPR 3/2/1，320=预览，176/160=降档
DARK_BG = (33, 36, 44)                # #13161e 弹窗底叠 6% 白卡片
LIGHT_BG = (242, 244, 247)            # 宿主浅色表面代表性近似

RUNTIME_ONLY_ITEMS = (
    "微信/支付宝实机扫码（specs/contact-support.md §5，离线解码不等于实机可扫/可领）",
    "保存/导出图片后在未知底色上的可扫性（标准码白底为此设计，实机行为不在此验证）",
    "浏览器真实缩放算法（mipmap+双线性；本工具用面积平均近似）",
    "透明区与真实卡片背景的混合（backdrop-filter/半透明底叠加宿主内容；本工具用纯色近似）",
)

# ---------------------------------------------------------------------------
# 权威 payload（仓库内记录，双源交叉核对）
# ---------------------------------------------------------------------------

def load_authoritative_payloads():
    """contact/support/redpacket 三条 payload，来自仓库内两处权威记录并要求一致：
    1. tests/test_contact_qr_assets.py::PAYLOAD_PROVENANCE（ast 读取字面量，机器可读）；
    2. specs/contact-support.md「唯一现行口径」正文里反引号包裹的 payload 原文（按文档顺序
       contact 在前、support 在后）。任一缺失或不一致即抛错，不静默降级。"""
    tree = ast.parse(TEST_FILE.read_text(encoding="utf-8"))
    provenance = None
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == "PAYLOAD_PROVENANCE":
                    provenance = ast.literal_eval(node.value)
    kinds = ["contact", "support", "redpacket"]
    if not isinstance(provenance, dict) or sorted(provenance) != sorted(kinds):
        raise RuntimeError("tests/test_contact_qr_assets.py 缺少合法的 PAYLOAD_PROVENANCE")
    spec_text = SPEC.read_text(encoding="utf-8")
    spec_urls = re.findall(r"payload `([^`]+)`", spec_text)
    if len(spec_urls) != len(kinds):
        raise RuntimeError("specs/contact-support.md 的 payload 记录数不是 %d：%d" % (len(kinds), len(spec_urls)))
    if spec_urls != [provenance[k] for k in kinds]:
        raise RuntimeError(
            "payload 双源不一致：spec=%r vs PAYLOAD_PROVENANCE=%r" % (spec_urls, provenance)
        )
    return dict(provenance), [
        "tests/test_contact_qr_assets.py::PAYLOAD_PROVENANCE",
        "specs/contact-support.md §2（正文 payload 原文，按 contact/support/redpacket 顺序，双源一致）",
    ]


# ---------------------------------------------------------------------------
# 纯标准库 PNG：解码（灰度 1-bit / 调色板 8-bit）→ 平面；合成；面积平均缩放；重编码
# ---------------------------------------------------------------------------

def _png_chunks(data):
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("PNG 魔数不符")
    pos = 8
    while pos + 8 <= len(data):
        (length,) = struct.unpack(">I", data[pos:pos + 4])
        ctype = data[pos + 4:pos + 8]
        body = data[pos + 8:pos + 8 + length]
        if len(body) != length:
            raise ValueError("PNG chunk 截断")
        yield ctype, body
        pos += 12 + length


def decode_png_planes(data):
    """解码成 r/g/b/a 四个 w*h 平面（bytes）。支持本仓库两类资产：
    ctype=0 depth=1（标准码灰度位图）与 ctype=3 depth=8（艺术码调色板），以及本工具
    自产变体的 ctype=6 depth=8（RGBA），均限非隔行。
    仓库资产实测全部 filter=0（行不过滤），其余 filter 仍按标准实现。"""
    w = h = depth = ctype = None
    plte = trns = None
    idat = bytearray()
    for ctype_chunk, body in _png_chunks(data):
        if ctype_chunk == b"IHDR":
            w, h, depth, ctype, comp, filt, inter = struct.unpack(">IIBBBBB", body)
            if comp != 0 or filt != 0:
                raise ValueError("不支持的 PNG 压缩/滤波方式")
            if inter != 0:
                raise ValueError("不支持隔行 PNG")
        elif ctype_chunk == b"PLTE":
            plte = body
        elif ctype_chunk == b"tRNS":
            trns = body
        elif ctype_chunk == b"IDAT":
            idat += body
        elif ctype_chunk == b"IEND":
            break
    if w is None:
        raise ValueError("缺 IHDR")
    channels = {0: 1, 3: 1, 6: 4}.get(ctype)
    if channels is None:
        raise ValueError("不支持的颜色类型 %d（本仓库只应有 0/3/6）" % ctype)
    if ctype in (3, 6) and depth != 8:
        raise ValueError("颜色类型 %d 的位深 %d 不支持" % (ctype, depth))
    if ctype == 0 and depth not in (1, 8):
        raise ValueError("灰度位深 %d 不支持" % depth)
    raw = zlib.decompress(bytes(idat))
    row_bytes = (w * channels * depth + 7) // 8
    if len(raw) != (row_bytes + 1) * h:
        raise ValueError("IDAT 解压后长度不符")
    bpp = max(1, channels * depth // 8)
    n = w * h
    lines = []
    prev = bytearray(row_bytes)
    pos = 0
    for _ in range(h):
        f = raw[pos]
        pos += 1
        cur = bytearray(raw[pos:pos + row_bytes])
        pos += row_bytes
        if f == 1:
            for i in range(bpp, row_bytes):
                cur[i] = (cur[i] + cur[i - bpp]) & 0xFF
        elif f == 2:
            for i in range(row_bytes):
                cur[i] = (cur[i] + prev[i]) & 0xFF
        elif f == 3:
            for i in range(row_bytes):
                a = cur[i - bpp] if i >= bpp else 0
                cur[i] = (cur[i] + ((a + prev[i]) >> 1)) & 0xFF
        elif f == 4:
            for i in range(row_bytes):
                a = cur[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                pa = abs(b - c)
                pb = abs(a - c)
                pc = abs(a + b - 2 * c)
                cur[i] = (cur[i] + (a if (pa <= pb and pa <= pc) else (b if pb <= pc else c))) & 0xFF
        elif f != 0:
            raise ValueError("未知 filter %d" % f)
        lines.append(bytes(cur))
        prev = cur
    # 平面展开
    if ctype == 0 and depth == 1:
        bit8 = [bytes((b >> s & 1) * 255 for s in range(7, -1, -1)) for b in range(256)]
        g = bytearray(n)
        for y, line in enumerate(lines):
            expanded = b"".join(bit8[b] for b in line)
            g[y * w:(y + 1) * w] = expanded[:w]
        return {"w": w, "h": h, "r": bytes(g), "g": bytes(g), "b": bytes(g), "a": b"\xff" * n}
    if ctype == 0 and depth == 8:
        return {"w": w, "h": h, "r": b"".join(lines), "g": b"".join(lines),
                "b": b"".join(lines), "a": b"\xff" * n}
    if ctype == 6:
        flat = b"".join(lines)
        return {"w": w, "h": h, "r": flat[0::4], "g": flat[1::4],
                "b": flat[2::4], "a": flat[3::4]}
    if ctype == 3:
        if not plte or len(plte) % 3 or len(plte) > 768:
            raise ValueError("PLTE 缺失或长度非法")
        colors = len(plte) // 3
        # PLTE 是逐项交错的 RGB 三元组（索引 i 的颜色＝plte[3i:3i+3]）；translate 需要 256 字节的
        # 分通道查表——此前按「三个 256 字节平面」切片，调色板多于一项时颜色解错（v864 修正）
        pad = b"\x00" * (256 - colors)
        if trns is None:
            trns = b"\xff" * colors
        if len(trns) < 256:
            trns = trns + b"\xff" * (256 - len(trns))
        idx = b"".join(lines)
        return {"w": w, "h": h,
                "r": idx.translate(plte[0::3] + pad), "g": idx.translate(plte[1::3] + pad),
                "b": idx.translate(plte[2::3] + pad), "a": idx.translate(trns)}
    raise ValueError("不可达分支")


def composite_over_bg(img, bg):
    """直线 alpha 合成到不透明纯色底，返回 (r, g, b) 平面；输出 alpha 恒 255。
    out = (src*a + bg*(255-a) + 127) // 255；不透明像素保持源值（艺术码少数透明点才写）。"""
    n = img["w"] * img["h"]
    a = img["a"]
    if a.count(255) == n:                       # 全不透明：合成是 no-op（标准码走这里）
        return img["r"], img["g"], img["b"]
    out_r = bytearray(img["r"])
    out_g = bytearray(img["g"])
    out_b = bytearray(img["b"])
    for i in range(n):
        av = a[i]
        if av == 255:
            continue
        if av == 0:
            out_r[i], out_g[i], out_b[i] = bg
        else:
            k = 255 - av
            out_r[i] = (img["r"][i] * av + bg[0] * k + 127) // 255
            out_g[i] = (img["g"][i] * av + bg[1] * k + 127) // 255
            out_b[i] = (img["b"][i] * av + bg[2] * k + 127) // 255
    return bytes(out_r), bytes(out_g), bytes(out_b)


def _span_weights(src_len, dst_len):
    """每个目标坐标覆盖的源区间（整数权重，分母统一为 src_len）。"""
    spans = []
    for d in range(dst_len):
        left = d * src_len
        right = left + src_len
        covs = []
        i = left // dst_len
        while i * dst_len < right:
            lo = max(i * dst_len, left)
            hi = min((i + 1) * dst_len, right)
            if hi > lo:
                covs.append((i, hi - lo))
            i += 1
        spans.append(covs)
    return spans


def resize_plane(plane, w, h, size):
    """面积平均缩放单通道（近似浏览器 downscale），先垂直后水平两趟分离；
    每趟各自按源长度归一化（权重和 = 源长度），避免权重相乘溢出。"""
    row_w = _span_weights(h, size)              # 目标行 -> [(源行, 权重)]
    col_w = _span_weights(w, size)              # 目标列 -> [(源列, 权重)]
    vh = h // 2
    inter = []
    for covs in row_w:
        acc = [0] * w
        for src_y, wt in covs:
            base = plane[src_y * w:(src_y + 1) * w]
            for x in range(w):
                acc[x] += base[x] * wt
        inter.append([(v + vh) // h for v in acc])
    out = bytearray(size * size)
    for y in range(size):
        acc = inter[y]
        row_base = y * size
        for x in range(size):
            total = 0
            for src_x, wt in col_w[x]:
                total += acc[src_x] * wt
            out[row_base + x] = (total + w // 2) // w
    return bytes(out)


def encode_png_rgb(r, g, b, size):
    """RGBA8、filter 0、zlib 快速档——只给 Vision 读，不追求体积。"""
    stride = size * 4
    raw = bytearray((stride + 1) * size)        # 每行前 1 字节 filter 类型（0）
    for y in range(size):
        row_base = y * (stride + 1)
        raw[row_base] = 0
        base = y * size
        for x in range(size):
            j = row_base + 1 + x * 4
            raw[j] = r[base + x]
            raw[j + 1] = g[base + x]
            raw[j + 2] = b[base + x]
            raw[j + 3] = 255
    def chunk(tag, body):
        return (struct.pack(">I", len(body)) + tag + body +
                struct.pack(">I", zlib.crc32(tag + body) & 0xFFFFFFFF))
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), 1)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) +
            chunk(b"IDAT", idat) + chunk(b"IEND", b""))


def shrink_square(img, size):
    """合成前提下的三通道同步缩放，返回 encode 后的 PNG 字节（不透明）。"""
    w, h = img["w"], img["h"]
    r = resize_plane(img["r"], w, h, size)
    g = resize_plane(img["g"], w, h, size)
    b = resize_plane(img["b"], w, h, size)
    return encode_png_rgb(r, g, b, size)


# ---------------------------------------------------------------------------
# Apple Vision 离线解码（osascript JXA；探针配方：options 必须传 NSDictionary.dictionary）
# ---------------------------------------------------------------------------

JXA_BATCH = """\
ObjC.import('Vision');
function decodeOne(path) {
  const url = $.NSURL.fileURLWithPath(path);
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $.NSDictionary.dictionary);
  const req = $.VNDetectBarcodesRequest.alloc.init;
  const err = Ref();
  const ok = handler.performRequestsError($.NSArray.arrayWithObject(req), err);
  if (!ok) {
    const desc = err[0].isNil() ? 'unknown' : ObjC.unwrap(err[0].localizedDescription);
    return { path: path, ok: false, error: desc, found: [] };
  }
  const results = ObjC.unwrap(req.results) || [];
  const found = [];
  for (let i = 0; i < results.length; i++) {
    found.push({ sym: ObjC.unwrap(results[i].symbology), payload: ObjC.unwrap(results[i].payloadStringValue) });
  }
  return { path: path, ok: true, found: found };
}
const argv = ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments);
const manifest = JSON.parse(ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(argv[4], 4, null)));
const out = [];
for (let i = 0; i < manifest.paths.length; i++) out.push(decodeOne(manifest.paths[i]));
JSON.stringify(out);
"""

JXA_PROBE = """\
ObjC.import('Vision');
($.VNImageRequestHandler !== undefined && $.VNDetectBarcodesRequest !== undefined) ? 'ok' : 'missing'
"""

_DECODER_CACHE = None


def decoder_available():
    """探测本机能否离线跑 Apple Vision（不触发任何网络）。结果缓存。"""
    global _DECODER_CACHE
    if _DECODER_CACHE is not None:
        return _DECODER_CACHE
    if sys.platform != "darwin":
        _DECODER_CACHE = (False, "NOT RUN：非 darwin 平台，无 osascript/Apple Vision")
        return _DECODER_CACHE
    osascript = shutil.which("osascript")
    if not osascript:
        _DECODER_CACHE = (False, "NOT RUN：PATH 上找不到 osascript")
        return _DECODER_CACHE
    try:
        with tempfile.TemporaryDirectory(prefix="qr_vision_probe_") as tmp:
            script = Path(tmp) / "probe.js"
            script.write_text(JXA_PROBE, encoding="utf-8")
            proc = subprocess.run(
                [osascript, "-l", "JavaScript", str(script)],
                capture_output=True, text=True, timeout=30,
            )
    except (OSError, subprocess.SubprocessError) as exc:
        _DECODER_CACHE = (False, "NOT RUN：osascript 探测失败（%s）" % exc)
        return _DECODER_CACHE
    if proc.returncode != 0 or proc.stdout.strip() != "ok":
        _DECODER_CACHE = (False, "NOT RUN：Vision 不可用（rc=%s, out=%r, err=%s）"
                          % (proc.returncode, proc.stdout.strip()[:80], proc.stderr.strip()[:120]))
        return _DECODER_CACHE
    _DECODER_CACHE = (True, "")
    return _DECODER_CACHE


def vision_decode_batch(paths):
    """一次 osascript 进程批量离线解码，返回 {path: [payload, ...]}。失败抛 RuntimeError。"""
    ok, reason = decoder_available()
    if not ok:
        raise RuntimeError(reason)
    osascript = shutil.which("osascript")
    with tempfile.TemporaryDirectory(prefix="qr_vision_batch_") as tmp:
        script = Path(tmp) / "batch.js"
        manifest = Path(tmp) / "manifest.json"
        script.write_text(JXA_BATCH, encoding="utf-8")
        manifest.write_text(json.dumps({"paths": [str(p) for p in paths]}), encoding="utf-8")
        proc = subprocess.run(
            [osascript, "-l", "JavaScript", str(script), str(manifest)],
            capture_output=True, text=True, timeout=180,
        )
        if proc.returncode != 0:
            raise RuntimeError("osascript 解码批处理失败 rc=%d：%s" % (proc.returncode, proc.stderr.strip()[:200]))
        results = json.loads(proc.stdout)
    by_path = {}
    for item in results:
        payloads = [f["payload"] for f in item.get("found", []) if f.get("sym") == "VNBarcodeSymbologyQR"]
        if item.get("ok") and not payloads:
            # 非条码结果或空结果都算「未解出」，调用方按 DECODE_FAIL 处理
            pass
        by_path[item["path"]] = payloads
    missing = [str(p) for p in paths if str(p) not in by_path]
    if missing:
        raise RuntimeError("解码结果缺 %d 项（%s...）" % (len(missing), missing[0]))
    return by_path


# ---------------------------------------------------------------------------
# 矩阵构建与验收
# ---------------------------------------------------------------------------

def extract_shard_pngs(shard_path):
    """分片 -> {(kind, style): png_bytes}。data URI 只在内存解码，不落盘资产。"""
    text = Path(shard_path).read_text(encoding="utf-8")
    found = {}
    for m in SHARD_RE.finditer(text):
        kind = m.group(1)
        for style, uri in zip(("artDark", "artLight", "standard"), m.groups()[1:]):
            if not uri.startswith("data:image/png;base64,"):
                raise RuntimeError("%s/%s 不是 png data URI" % (kind, style))
            found[(kind, style)] = base64.b64decode(uri.split(",", 1)[1])
    if len(found) != 9:
        raise RuntimeError("分片应含 9 张 PNG（三类 × 三张），实得 %d" % len(found))
    return found


def run_acceptance(shard_path=SHARD):
    """跑完整矩阵，返回报告 dict（结构见模块 docstring 与 --json）。"""
    payloads, sources = load_authoritative_payloads()
    pngs = extract_shard_pngs(shard_path)
    report = {
        "mode": "qr-offline-decode-acceptance",
        "decoder": {"backend": "Apple Vision VNDetectBarcodesRequest（osascript JXA，离线）",
                    "available": None, "not_run_reason": ""},
        "authoritative_payloads": payloads,
        "authoritative_sources": sources,
        "variants": [],
        "not_run": [],
        "runtime_only_not_covered": list(RUNTIME_ONLY_ITEMS),
        "committed_sizes_note": "已提交尺寸仅 980×980；320/196/176/160 是 CSS 展示框（specs/contact-support.md），"
                                "各档为合成缩放变体，非仓库资产。",
        "evidence_lines_note": "SHA-256 字节身份（tests/test_contact_qr_assets.py）与解码 payload（本工具）"
                               "是两条独立证据，任一条通过都不替代另一条。",
    }
    ok, reason = decoder_available()
    report["decoder"]["available"] = ok
    report["decoder"]["not_run_reason"] = reason
    if not ok:
        report["not_run"].append({"scope": "全部 %d 个解码变体" % (len(payloads) * (2 * 2 * len(SIZES) + len(SIZES))),
                                  "reason": reason})
        return report

    variants = []           # (meta, png_bytes)
    for kind in sorted(payloads):            # contact / redpacket / support
        for style in ("artDark", "artLight", "standard"):
            img = decode_png_planes(pngs[(kind, style)])
            alpha = img["a"]
            label = "%s/%s" % (kind, style)
            if style == "standard":
                if alpha.count(255) != img["w"] * img["h"]:
                    raise RuntimeError("%s 标准码存在透明像素，合成 no-op 前提不成立" % label)
                for size in SIZES:
                    png = pngs[(kind, style)] if size == 980 else shrink_square(img, size)
                    variants.append(({"image": label, "kind": kind, "style": style, "bg": "n/a(不透明)",
                                      "size": size, "gate": True}, png))
                continue
            # 艺术码：先合成（深/浅底）再缩放；深码门禁=深底，浅码门禁=浅底
            native_bg = DARK_BG if style == "artDark" else LIGHT_BG
            for bg_name, bg in (("dark", DARK_BG), ("light", LIGHT_BG)):
                planes = composite_over_bg(img, bg)
                for size in SIZES:
                    png = (encode_png_rgb(planes[0], planes[1], planes[2], size)
                           if size == img["w"]
                           else encode_png_rgb(resize_plane(planes[0], img["w"], img["h"], size),
                                               resize_plane(planes[1], img["w"], img["h"], size),
                                               resize_plane(planes[2], img["w"], img["h"], size), size))
                    gate = bg is native_bg
                    variants.append(({"image": label, "kind": kind, "style": style,
                                      "bg": bg_name, "size": size, "gate": gate}, png))

    with tempfile.TemporaryDirectory(prefix="qr_variants_") as tmp:
        paths = []
        for i, (meta, png) in enumerate(variants):
            p = Path(tmp) / ("v%03d_%s_%s_%d.png" % (i, meta["kind"], meta["style"], meta["size"]))
            p.write_bytes(png)
            paths.append(p)
        decoded = vision_decode_batch(paths)

    gate_fail = 0
    for (meta, _png), p in zip(variants, paths):
        found = decoded.get(str(p), [])
        expected = payloads[meta["kind"]]
        if len(found) == 1 and found[0] == expected:
            result = "PASS" if meta["gate"] else "INFO-PASS"
        elif not found:
            result = "DECODE_FAIL" if meta["gate"] else "INFO-DECODE_FAIL"
        else:
            result = "MISMATCH" if meta["gate"] else "INFO-MISMATCH"
        if meta["gate"] and result not in ("PASS",):
            gate_fail += 1
        report["variants"].append(dict(meta, decoded=found, expected=expected, result=result))
    report["summary"] = {
        "total_variants": len(variants),
        "gate_total": sum(1 for m, _ in variants if m["gate"]),
        "gate_fail": gate_fail,
        "info_total": sum(1 for m, _ in variants if not m["gate"]),
    }
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description="「联系与支持」二维码离线解码验收（不访问任何 URL）")
    parser.add_argument("--json", action="store_true", help="输出 JSON 报告")
    parser.add_argument("--shard", default=str(SHARD), help="资产分片路径（默认仓库分片）")
    args = parser.parse_args(argv)
    try:
        report = run_acceptance(Path(args.shard))
    except (RuntimeError, OSError, ValueError) as exc:
        print("ERROR: %s" % exc, file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        d = report["decoder"]
        if not d["available"]:
            print("解码器不可用：%s" % d["not_run_reason"])
            print("NOT RUN 项：%s" % "; ".join(n["scope"] for n in report["not_run"]))
            return 3
        print("解码器：%s" % d["backend"])
        print("权威 payload：")
        for kind, url in report["authoritative_payloads"].items():
            print("  %s: %s" % (kind, url))
        for v in report["variants"]:
            print("  [%s] %-22s bg=%-12s size=%4d -> %s" %
                  (v["result"], v["image"], v["bg"], v["size"],
                   v["decoded"][0] if len(v["decoded"]) == 1 else "(%d 个结果)" % len(v["decoded"])))
        s = report["summary"]
        print("门禁 %d/%d 通过（INFO %d 项不进门禁）；哈希线见 tests/test_contact_qr_assets.py，两线独立。"
              % (s["gate_total"] - s["gate_fail"], s["gate_total"], s["info_total"]))
        for item in report["runtime_only_not_covered"]:
            print("  运行时验收项（本工具不覆盖）：%s" % item)
    if not report["decoder"]["available"]:
        return 3
    return 0 if report["summary"]["gate_fail"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
