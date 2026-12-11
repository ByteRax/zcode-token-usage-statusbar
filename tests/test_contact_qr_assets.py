"""「联系与支持」弹窗内嵌二维码资产的完整性契约（specs/contact-support.md）。

分片 src/overlay/05-contact-support-assets.js 以构建期内嵌 data URI 携带六张 PNG（联系/打赏 ×
深浅艺术码 + 各自黑白标准码）。本测试钉三条线：
1. 字节身份：解码后的 PNG SHA-256 逐字节等于权威清单（contact 三张＝维护者工作包 assets/qr，
   2026-12-06，324/324 离线解码通过；support 三张＝2026-12-11 维护者换新微信收款码后的原地
   重生成，同几何同风格、纠错 H→Q，cv2 离线解码 7/7 含 196px 展示尺寸；payload 等价性由
   PAYLOAD_PROVENANCE 传递，不在本测试重复解码）。
2. PNG 形状：980×980 RGBA；艺术码四边 4 模块安静区（80px）全透明、图内存在透明像素；
   标准码完全不透明白底（保存导出物在未知底色上仍可扫）。
3. 分片卫生：除六条 data URI 外无其他网络/脚本面。

Pillow 仅作像素级校验，与图集 QA 同为 CI/开发环境依赖；缺库时跳过像素断言并如实标注。
"""
import base64
import hashlib
import io
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHARD = ROOT / "src" / "overlay" / "05-contact-support-assets.js"

# 权威清单：contact 三条＝工作包 assets/qr/manifest.json（2026-12-06 版本 1.1，透明背景艺术码）；
# support 三条＝2026-12-11 维护者换新微信收款码后的原地重生成（v6-Q，同 980px/41 模块几何与
# 单色艺术码设计，cv2 离线解码 7/7）。SVG 矢量源不随产物分发、本测试不校验；PNG 六条是硬契约。
MANIFEST_SHA256 = {
    "contact-art-dark.png": "46ecc7a83e217751e61db6a504a49eebfa4a45ae4ddfe8b14979e790031d313b",
    "contact-art-light.png": "d4d0a070a22845d8bbe6a80caccdd9fd8a8ab60e3e649c5270491be1b08e1c3c",
    "contact-standard.png": "cb6eca4b04e9f218d6d58717f82713c6f45fdab1f4b6128aaadc2a12165eca21",
    "support-art-dark.png": "454a26f39fe9ad0e229ff5c67719afd539ee4c388ebb93d1960d261b747b3502",
    "support-art-light.png": "b36594e29081c48690ddd87fe646ff29debb8251b9095a8710f3cf198d32c443",
    "support-standard.png": "0ec630773612fdf7193579272d3d552847aeca2e4e7e569f9333ffbba66db5b7",
}
PAYLOAD_PROVENANCE = {
    "contact": "https://u.wechat.com/EIg1VB_D-bOgyUCDrrKuqhE?s=3",
    "support": "https://payapp.wechatpay.cn/sjt/qr/AQFbKTZRdIPcT7xzW_9GJg2N",
}
FILE_FOR = {
    ("contact", "artDark"): "contact-art-dark.png",
    ("contact", "artLight"): "contact-art-light.png",
    ("contact", "standard"): "contact-standard.png",
    ("support", "artDark"): "support-art-dark.png",
    ("support", "artLight"): "support-art-light.png",
    ("support", "standard"): "support-standard.png",
}
SHARD_RE = re.compile(
    r"(contact|support): \{\s*artDark: \"([^\"]+)\",\s*"
    r"artLight: \"([^\"]+)\",\s*standard: \"([^\"]+)\"\s*\}",
    re.S,
)


def load_assets():
    text = SHARD.read_text(encoding="utf-8")
    found = {m.group(1): {"artDark": m.group(2), "artLight": m.group(3), "standard": m.group(4)}
             for m in SHARD_RE.finditer(text)}
    return text, found


def png_bytes(data_uri):
    assert data_uri.startswith("data:image/png;base64,"), "非 png data URI"
    return base64.b64decode(data_uri.split(",", 1)[1])


class ContactQrAssetsTest(unittest.TestCase):
    def setUp(self):
        self.text, self.assets = load_assets()

    def test_shard_exposes_exactly_six_entries_for_two_kinds(self):
        self.assertEqual(sorted(self.assets.keys()), ["contact", "support"])
        for kind, entry in self.assets.items():
            self.assertEqual(sorted(entry.keys()), ["artDark", "artLight", "standard"])
            for key, uri in entry.items():
                self.assertRegex(uri, r"^data:image/png;base64,[A-Za-z0-9+/=]+$")

    def test_payload_provenance_recorded(self):
        """payload 原文入档（离线解码等价由各清单生成时的解码报告传递；运行时不得出现可点击链接）。"""
        for payload in PAYLOAD_PROVENANCE.values():
            self.assertNotIn(payload, self.text, "payload 原文不得进入运行时分片")

    def test_png_bytes_match_manifest_sha256(self):
        for (kind, key), fname in FILE_FOR.items():
            raw = png_bytes(self.assets[kind][key])
            self.assertEqual(
                hashlib.sha256(raw).hexdigest(), MANIFEST_SHA256[fname],
                "%s 字节与工作包权威清单不符" % fname,
            )
            self.assertEqual(raw[:8], b"\x89PNG\r\n\x1a\n", fname + " PNG 魔数")

    def test_no_network_or_script_surface_in_shard(self):
        stripped = SHARD_RE.sub("", self.text)
        self.assertNotIn("http://", stripped)
        self.assertNotIn("https://", stripped)
        for needle in ("wxp://", "u.wechat.com", "<script", "javascript:", "eval("):
            self.assertNotIn(needle, stripped)

    def test_png_pixel_shape_with_pillow(self):
        try:
            from PIL import Image  # noqa: F401  CI 与开发环境依赖（同图集 QA），缺库跳过像素断言
        except ImportError:
            self.skipTest("Pillow 不可用：像素级校验跳过（字节级契约已由 sha256 用例覆盖）")
        for (kind, key), fname in FILE_FOR.items():
            img = Image.open(io.BytesIO(png_bytes(self.assets[kind][key]))).convert("RGBA")
            self.assertEqual(img.size, (980, 980), fname + " 尺寸")
            alpha = img.getchannel("A")
            alpha_min, alpha_max = alpha.getextrema()
            if key == "standard":
                self.assertEqual(alpha_min, 255, fname + " 标准码必须完全不透明")
                continue
            self.assertEqual(alpha_min, 0, fname + " 艺术码必须有透明像素")
            self.assertEqual(alpha_max, 255, fname + " 艺术码模块不透明")
            band = alpha.crop((0, 0, 980, 80))
            self.assertEqual(band.getextrema()[1], 0, fname + " 顶边安静区必须全透明")
            band = alpha.crop((0, 900, 980, 980))
            self.assertEqual(band.getextrema()[1], 0, fname + " 底边安静区必须全透明")
            band = alpha.crop((0, 0, 80, 980))
            self.assertEqual(band.getextrema()[1], 0, fname + " 左边安静区必须全透明")
            band = alpha.crop((900, 0, 980, 980))
            self.assertEqual(band.getextrema()[1], 0, fname + " 右边安静区必须全透明")


if __name__ == "__main__":
    unittest.main()
