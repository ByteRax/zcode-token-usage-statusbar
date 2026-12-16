"""「联系与支持」弹窗内嵌二维码资产的完整性契约（specs/contact-support.md）。

分片 src/overlay/05-contact-support-assets.js 以构建期内嵌 data URI 携带六张 PNG（联系/打赏 ×
深浅艺术码 + 各自黑白标准码）。本测试钉四条线，**哈希与解码是两条独立证据，互不替代**：
1. 字节身份：解码后的 PNG SHA-256 逐字节等于权威清单（contact 三张＝维护者工作包 assets/qr，
   2026-12-06，324/324 离线解码通过；support 三张＝2026-12-11 维护者换新微信收款码后的原地
   重生成，同几何同风格、纠错 H→Q，cv2 离线解码 7/7 含 196px 展示尺寸）。
2. 内容可扫性（R07 起，scripts/verify_qr_payloads.py）：Apple Vision 离线解码（osascript JXA，
   不访问任何 URL），每张图解出的 payload 逐字符等于 PAYLOAD_PROVENANCE。矩阵＝6 图 ×
   {980 原图 + 深浅背景合成 × DPR 1/2/3（196/392/588px）}＝40 变体；只对运行时真实配对
   （深主题 artDark/浅主题 artLight/standard，09-instance-settings-and-notes.js:1362）判门禁，
   交叉配对仅 INFO。工具或解码器缺失时整类 skipUnless 并标注 NOT RUN/BLOCKED。
3. PNG 形状：980×980 RGBA；艺术码四边 4 模块安静区（80px）全透明、图内存在透明像素；
   标准码完全不透明白底（保存导出物在未知底色上仍可扫）。
4. 分片卫生：除六条 data URI 外无其他网络/脚本面。

运行时验收项（本测试与工具均不覆盖，不得视为已验）：微信实机扫码（specs/contact-support.md
§5）、保存/导出图片到未知底色、浏览器真实缩放算法、透明区与真实卡片背景的混合。

Pillow 仅作像素级校验，与图集 QA 同为 CI/开发环境依赖；缺库时跳过像素断言并如实标注。
"""
import base64
import hashlib
import io
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHARD = ROOT / "src" / "overlay" / "05-contact-support-assets.js"
sys.path.insert(0, str(ROOT / "scripts"))
import verify_qr_payloads as vqp  # noqa: E402  离线解码验收工具（纯标准库）

# 权威清单：contact 三条＝工作包 assets/qr/manifest.json（2026-12-06 版本 1.1，透明背景艺术码）；
# support 三条＝2026-12-11 维护者换新微信收款码后的原地重生成（v6-Q，同 980px/41 模块几何与
# 单色艺术码设计，cv2 离线解码 7/7）。SVG 矢量源不随产物分发、本测试不校验；PNG 六条是硬契约。
MANIFEST_SHA256 = {
    "contact-art-dark.png": "e7695eca463658136ac80c3d0e9727b5329b16a335c0c4e4f444f3d11673894b",
    "contact-art-light.png": "f9a022f146dcd7d6a2d8fc41a9e0af1d6bf3fb9e328b19c4a85eea3bf3a69616",
    "contact-standard.png": "e71898bce756152cded06a701d76295be33cf96e26ffb627a9f4f0c5072cf876",
    "support-art-dark.png": "040efffac505ebd066fb7f89d1911d438d048f49c1f3df20efb5cb41e133a8e6",
    "support-art-light.png": "57731355a475e5df5ce4af49ffc9755a60c22d551c7557a28f0b979e87c89714",
    "support-standard.png": "a6d66fce7b339cd595a8fcdb5a7eb1a3f8e71fc87d33cb6d8f9b8c6c80ab3d30",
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
        """字节身份线：哈希通过只证明「是同一张图」，不证明「内容可扫」——
        解码 payload 验收独立在 QrPayloadDecodeAcceptance，缺一不可。"""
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


class QrPayloadRecordsAgreeTest(unittest.TestCase):
    """权威 payload 双源一致性（纯文本核对，不需要解码器，不参与 skip）。"""

    def test_spec_payload_records_match_provenance(self):
        payloads, _sources = vqp.load_authoritative_payloads()
        self.assertEqual(payloads, dict(PAYLOAD_PROVENANCE))
        self.assertEqual(payloads["contact"],
                         "https://u.wechat.com/EIg1VB_D-bOgyUCDrrKuqhE?s=3")
        self.assertEqual(payloads["support"],
                         "https://payapp.wechatpay.cn/sjt/qr/AQFbKTZRdIPcT7xzW_9GJg2N")


_DECODER_OK, _DECODER_REASON = vqp.decoder_available()


@unittest.skipUnless(_DECODER_OK, _DECODER_REASON or "二维码离线解码器不可用")
class QrPayloadDecodeAcceptanceTest(unittest.TestCase):
    """内容可扫性线：离线解码 payload 逐图逐字符比对（scripts/verify_qr_payloads.py）。

    skip 语义：解码器不可用时整类 NOT RUN/BLOCKED（原因写入 skip 消息）；
    哈希用例（test_png_bytes_match_manifest_sha256）此时仍然独立运行——它通过
    **不代表**解码验收完成，两条证据必须分别陈述。
    """

    EXPECTED_MATRIX = {"total_variants": 40, "gate_total": 24}

    @classmethod
    def setUpClass(cls):
        cls.report = vqp.run_acceptance()

    def test_matrix_full_size_not_shrunk(self):
        """矩阵不缩水：40 变体（6 图 × 980 原图 + 合成/缩放），NOT RUN 必须为空；
        已提交尺寸只有 980（196px 是 CSS 展示框，非仓库文件）。"""
        self.assertEqual(self.report["not_run"], [], "存在 NOT RUN 项，矩阵不完整")
        summary = self.report["summary"]
        self.assertEqual(summary["total_variants"], self.EXPECTED_MATRIX["total_variants"])
        self.assertEqual(summary["gate_total"], self.EXPECTED_MATRIX["gate_total"])
        self.assertTrue(self.report["decoder"]["available"])

    def test_gated_variants_all_pass(self):
        """门禁口径（运行时真实配对）：24 个变体全部 PASS。"""
        summary = self.report["summary"]
        self.assertEqual(summary["gate_fail"], 0, "存在门禁 FAIL 变体")
        gated = [v for v in self.report["variants"] if v["gate"]]
        self.assertEqual(len(gated), self.EXPECTED_MATRIX["gate_total"])
        for v in gated:
            self.assertEqual(v["result"], "PASS", "%s bg=%s size=%d" %
                             (v["image"], v["bg"], v["size"]))

    def test_decoded_payload_equals_provenance_per_image(self):
        """每张图解出的 payload 断言到具体字符串（与 PAYLOAD_PROVENANCE 逐字符相等）。"""
        by_image = {}
        for v in self.report["variants"]:
            by_image.setdefault(v["image"], []).append(v)
        self.assertEqual(sorted(by_image),
                         sorted({"%s/%s" % (k, s) for k, s in FILE_FOR}))
        for (kind, key), fname in FILE_FOR.items():
            for v in by_image["%s/%s" % (kind, key)]:
                if not v["gate"]:
                    continue
                self.assertEqual(v["decoded"], [PAYLOAD_PROVENANCE[kind]],
                                 "%s（%s bg=%s %dpx）解码 payload 与权威常量不符"
                                 % (fname, v["style"], v["bg"], v["size"]))

    def test_cross_pairing_reported_informationally(self):
        """交叉配对（运行时不存在的组合）只 INFO 不门禁；结果如实留档，不静默丢弃。"""
        cross = [v for v in self.report["variants"] if not v["gate"]]
        self.assertEqual(len(cross), self.EXPECTED_MATRIX["total_variants"]
                         - self.EXPECTED_MATRIX["gate_total"])
        for v in cross:
            self.assertTrue(v["result"].startswith("INFO-"), v)


if __name__ == "__main__":
    unittest.main()
