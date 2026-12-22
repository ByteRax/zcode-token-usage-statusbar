"""「联系与支持」弹窗内嵌二维码资产的完整性契约（specs/contact-support.md）。

分片 src/overlay/05-contact-support-assets.js 以构建期内嵌 data URI 携带九张 PNG（联系/打赏/领红包 ×
深浅艺术码 + 各自黑白标准码；v864 起三卡）。本测试钉这几条线，**哈希与解码是两条独立证据，互不替代**：
1. 字节身份：解码后的 PNG SHA-256 逐字节等于权威清单（contact 三张＝维护者工作包 assets/qr，
   2026-12-06，324/324 离线解码通过；support 三张＝2026-12-11 维护者换新微信收款码后的原地
   重生成，同几何同风格、纠错 H→Q；redpacket 三张＝scripts/build_contact_qr.py 从支付宝红包活动
   原始数据本地生成，v6-H）。
2. 内容可扫性（R07 起，scripts/verify_qr_payloads.py）：Apple Vision 离线解码（osascript JXA，
   不访问任何 URL），每张图解出的 payload 逐字符等于 PAYLOAD_PROVENANCE。矩阵＝9 图 ×
   {980 原图 + 深浅背景合成 × 各档缩放}＝105 变体；只对运行时真实配对（深主题 artDark/浅主题
   artLight/standard，09-instance-settings-and-notes.js 的 `themeDark ? artDark : artLight`）判门禁，
   交叉配对仅 INFO。工具或解码器缺失时整类 skipUnless 并标注 NOT RUN/BLOCKED。
3. 生成器一致性（v864）：领红包三张的分片内嵌像素等于 scripts/build_contact_qr.py 当前生成结果
   （按解码后的像素比对——PNG 压缩字节随 zlib 实现可能不同，像素与颜色才是契约）；矢量源与
   分片同步；二维码中心图标与 ZU_ICONS.redpacket 同一份几何；payload 只在生成器与测试/规格里出现。
4. PNG 形状：980×980 RGBA；艺术码四边 4 模块安静区（80px）全透明、图内存在透明像素；
   标准码完全不透明白底（放大预览与未知底色上仍可扫）。
5. 分片卫生：除九条 data URI 外无其他网络/脚本面。

运行时验收项（本测试与工具均不覆盖，不得视为已验）：微信/支付宝实机扫码（specs/contact-support.md
§5）、浏览器真实缩放算法、透明区与真实卡片背景的混合。

Pillow 仅作像素级校验，与图集 QA 同为 CI/开发环境依赖；缺库时跳过像素断言并如实标注。
"""
import base64
import hashlib
import io
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
SHARD = ROOT / "src" / "overlay" / "05-contact-support-assets.js"
ICON_SHARD = ROOT / "src" / "overlay" / "00-ui-a-tokens-and-icons.js"
sys.path.insert(0, str(ROOT / "scripts"))
import verify_qr_payloads as vqp  # noqa: E402  离线解码验收工具（纯标准库）
import build_contact_qr as bcq  # noqa: E402  领红包二维码生成器（纯标准库，唯一数据源）

# 权威清单：contact/support 六条＝维护者提供与原地重生成（SVG 矢量源不随产物分发、本测试不校验）；
# redpacket 三条＝scripts/build_contact_qr.py 生成（像素一致性另有生成器一致性用例）。PNG 九条是硬契约。
MANIFEST_SHA256 = {
    "contact-art-dark.png": "e7695eca463658136ac80c3d0e9727b5329b16a335c0c4e4f444f3d11673894b",
    "contact-art-light.png": "f9a022f146dcd7d6a2d8fc41a9e0af1d6bf3fb9e328b19c4a85eea3bf3a69616",
    "contact-standard.png": "e71898bce756152cded06a701d76295be33cf96e26ffb627a9f4f0c5072cf876",
    "support-art-dark.png": "040efffac505ebd066fb7f89d1911d438d048f49c1f3df20efb5cb41e133a8e6",
    "support-art-light.png": "57731355a475e5df5ce4af49ffc9755a60c22d551c7557a28f0b979e87c89714",
    "support-standard.png": "a6d66fce7b339cd595a8fcdb5a7eb1a3f8e71fc87d33cb6d8f9b8c6c80ab3d30",
    "redpacket-art-dark.png": "1ec86895f7e8de3a063210f44f06290abb07560dc61ba57fe4f17f212512fc1f",
    "redpacket-art-light.png": "cd7ce3667d7d112191a66742b88a6c6e6d080d775b3864068d642dc627884949",
    "redpacket-standard.png": "4ff632a9d3d99d6f840e2f920b30dbf227c40c947a0f1438536a935ae0f3a098",
}
ALIPAY_REDPACKET_PAYLOAD = "4VMd19616971pnw1v3hhi7tyr46ZiD"   # 支付宝红包活动二维码原始数据（非 URL）
PAYLOAD_PROVENANCE = {
    "contact": "https://u.wechat.com/EIg1VB_D-bOgyUCDrrKuqhE?s=3",
    "support": "https://payapp.wechatpay.cn/sjt/qr/AQFbKTZRdIPcT7xzW_9GJg2N",
    "redpacket": "4VMd19616971pnw1v3hhi7tyr46ZiD",   # 字面量：verify_qr_payloads 用 ast.literal_eval 读本表
}
FILE_FOR = {
    ("contact", "artDark"): "contact-art-dark.png",
    ("contact", "artLight"): "contact-art-light.png",
    ("contact", "standard"): "contact-standard.png",
    ("support", "artDark"): "support-art-dark.png",
    ("support", "artLight"): "support-art-light.png",
    ("support", "standard"): "support-standard.png",
    ("redpacket", "artDark"): "redpacket-art-dark.png",
    ("redpacket", "artLight"): "redpacket-art-light.png",
    ("redpacket", "standard"): "redpacket-standard.png",
}
SHARD_RE = re.compile(
    r"(contact|support|redpacket): \{\s*artDark: \"([^\"]+)\",\s*"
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

    def test_shard_exposes_exactly_nine_entries_for_three_kinds(self):
        self.assertEqual(sorted(self.assets.keys()), ["contact", "redpacket", "support"])
        for kind, entry in self.assets.items():
            self.assertEqual(sorted(entry.keys()), ["artDark", "artLight", "standard"])
            for key, uri in entry.items():
                self.assertRegex(uri, r"^data:image/png;base64,[A-Za-z0-9+/=]+$")

    def test_payload_provenance_recorded(self):
        """payload 原文入档（离线解码等价由各清单生成时的解码报告传递；运行时不得出现可点击链接）。"""
        for payload in PAYLOAD_PROVENANCE.values():
            self.assertNotIn(payload, self.text, "payload 原文不得进入运行时分片")

    def test_alipay_payload_absent_from_every_runtime_shard(self):
        """支付宝红包原始数据只存在于生成器、测试与规格，不得散落进任何运行时分片（不重编码、不拼接）。"""
        for shard in sorted((ROOT / "src" / "overlay").glob("*.js")):
            self.assertNotIn(ALIPAY_REDPACKET_PAYLOAD, shard.read_text(encoding="utf-8"), shard.name)

    def test_png_bytes_match_manifest_sha256(self):
        """字节身份线：哈希通过只证明「是同一张图」，不证明「内容可扫」——
        解码 payload 验收独立在 QrPayloadDecodeAcceptance，缺一不可。"""
        for (kind, key), fname in FILE_FOR.items():
            raw = png_bytes(self.assets[kind][key])
            self.assertEqual(
                hashlib.sha256(raw).hexdigest(), MANIFEST_SHA256[fname],
                "%s 字节与权威清单不符" % fname,
            )
            self.assertEqual(raw[:8], b"\x89PNG\r\n\x1a\n", fname + " PNG 魔数")

    def test_no_network_or_script_surface_in_shard(self):
        stripped = SHARD_RE.sub("", self.text)
        self.assertNotIn("http://", stripped)
        self.assertNotIn("https://", stripped)
        for needle in ("wxp://", "u.wechat.com", "alipay", "<script", "javascript:", "eval("):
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
        self.assertEqual(payloads["redpacket"], "4VMd19616971pnw1v3hhi7tyr46ZiD")

    def test_disagreeing_or_missing_spec_record_is_rejected(self):
        """双源校验的负向路径：规格里的 payload 记录与测试常量不一致、或记录数不对，必须抛错而不是静默放行。"""
        spec_text = vqp.SPEC.read_text(encoding="utf-8")
        good = PAYLOAD_PROVENANCE["redpacket"]
        self.assertIn("payload `" + good + "`", spec_text)
        with tempfile.TemporaryDirectory(prefix="qr_spec_") as tmp:
            bad = Path(tmp) / "disagree.md"
            bad.write_text(spec_text.replace("payload `" + good + "`", "payload `" + good[:-1] + "X`", 1), encoding="utf-8")
            with mock.patch.object(vqp, "SPEC", bad):
                with self.assertRaises(RuntimeError):
                    vqp.load_authoritative_payloads()
            short = Path(tmp) / "short.md"
            short.write_text(spec_text.replace("payload `" + good + "`", "活动原始数据", 1), encoding="utf-8")
            with mock.patch.object(vqp, "SPEC", short):
                with self.assertRaises(RuntimeError):
                    vqp.load_authoritative_payloads()


class RedpacketGeneratorAgreementTest(unittest.TestCase):
    """领红包资产生成器一致性（纯标准库）：分片内嵌像素＝生成器当前输出、矢量源同步、图标几何同源。
    解码 payload 的逐字符验收在 QrPayloadDecodeAcceptance；本类只保证「分片里的就是生成器算出来的」。"""

    @classmethod
    def setUpClass(cls):
        cls.pngs, cls.svgs, (cls.matrix, cls.scores) = bcq.generate()
        _, cls.assets = load_assets()

    def _planes(self, data_uri):
        return vqp.decode_png_planes(png_bytes(data_uri))

    def test_payload_single_source(self):
        """活动原始数据只在生成器里维护一次；测试与规格里的记录与它逐字符相等。"""
        self.assertEqual(bcq.ALIPAY_REDPACKET_PAYLOAD, ALIPAY_REDPACKET_PAYLOAD)
        self.assertEqual(len(ALIPAY_REDPACKET_PAYLOAD.encode("ascii")), 30, "原始数据 30 个 ASCII 字符")
        self.assertNotRegex(ALIPAY_REDPACKET_PAYLOAD, r"^https?://|[/:?=&\s]", "不是 URL、无空白、无改写痕迹")

    def test_embedded_pixels_equal_generator_output(self):
        for style, name in (("artDark", "redpacket-art-dark.png"), ("artLight", "redpacket-art-light.png"),
                            ("standard", "redpacket-standard.png")):
            embedded = self._planes(self.assets["redpacket"][style])
            fresh = vqp.decode_png_planes(self.pngs[name])
            for plane in ("w", "h", "r", "g", "b", "a"):
                self.assertEqual(embedded[plane], fresh[plane], "%s 的 %s 平面与生成器输出不一致" % (name, plane))
        dark, light = (self._planes(self.assets["redpacket"][k]) for k in ("artDark", "artLight"))
        self.assertEqual(dark["a"], light["a"], "深浅艺术码共用同一形状（仅颜色不同）")
        self.assertEqual(dark["a"][0], 0, "静区角透明")
        opaque = [i for i, a in enumerate(dark["a"]) if a == 255]
        self.assertEqual({(dark["r"][i], dark["g"][i], dark["b"][i]) for i in opaque}, {bcq.ART_DARK_RGB}, "深色艺术码单色")
        opaque = [i for i, a in enumerate(light["a"]) if a == 255]
        self.assertEqual({(light["r"][i], light["g"][i], light["b"][i]) for i in opaque}, {bcq.ART_LIGHT_RGB}, "浅色艺术码单色")

    def test_check_accepts_committed_bytes_and_reports_drift(self):
        """`build_contact_qr.py --check` 的正负两条路径：已提交字节必须判 OK；分片像素或矢量源漂移必须判 FAIL
        （变异「把像素比较弱化成只比尺寸」要能被杀）。"""
        ok, problems = bcq.check()
        self.assertTrue(ok, problems)
        pngs, svgs, _info = bcq.generate()
        text = SHARD.read_text(encoding="utf-8")
        entry = next(m for m in vqp.SHARD_RE.finditer(text) if m.group(1) == "redpacket")
        with tempfile.TemporaryDirectory(prefix="qr_check_") as tmp:
            # 艺术码位换成标准码字节：尺寸相同、像素不同——只比尺寸的假 check 会放过
            std_uri = "data:image/png;base64," + base64.b64encode(pngs["redpacket-standard.png"]).decode("ascii")
            doctored = Path(tmp) / "assets.js"
            doctored.write_text(text[:entry.start(2)] + std_uri + text[entry.end(2):], encoding="utf-8")
            with mock.patch.object(bcq, "SHARD", doctored):
                ok, problems = bcq.check()
            self.assertFalse(ok, "分片像素漂移未被 --check 发现")
            self.assertTrue(any("redpacket-art-dark.png" in p for p in problems), problems)
            # 矢量源缺失同样判漂移
            with mock.patch.object(bcq, "SVG_DIR", Path(tmp) / "missing"):
                ok, problems = bcq.check()
            self.assertFalse(ok)
            self.assertTrue(all(name in " ".join(problems) for name in svgs), problems)

    def test_center_logo_geometry_sampled_directly(self):
        """直接采样覆盖率函数（不经过已提交字节，生成器与字节一起漂移时也能抓）：
        印章圆心与其内腔无墨、圆环有墨、两段封口弧线各自有墨、让位缺口正中无墨、红包身左缘有墨、身内空白无墨。"""
        cov = bcq._logo_coverage
        hw = bcq.LOGO_STROKE / 2
        cx, cy, r = bcq.LOGO_SEAL
        (a, _ca, b), (c, _cc, d) = bcq.FLAP_SEGMENTS
        p0, p1, p2 = bcq.LOGO_FLAP

        def arc_y(x):
            t = (x - p0[0]) / (p2[0] - p0[0])
            return (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t * t * p2[1]

        self.assertEqual((a[0], b[0], c[0], d[0]), (p0[0],) + tuple(bcq.LOGO_FLAP_GAP) + (p2[0],))   # 左段 [4,9]、右段 [15,20]
        for start, end in ((a, b), (c, d)):                   # 两段弧线的中点都该有墨
            x = (start[0] + end[0]) / 2
            self.assertTrue(cov(x, arc_y(x), hw), (x, arc_y(x)))
        gap_x = (b[0] + c[0]) / 2                              # 让位缺口正中：整条弧线在此不留墨
        self.assertFalse(cov(gap_x, arc_y(gap_x), hw), (gap_x, arc_y(gap_x)))
        self.assertFalse(cov(cx, cy, hw))                      # 印章圆心
        self.assertTrue(cov(cx, cy + r, hw))                   # 印章圆环
        bx, by, bw, bh, _rx = bcq.LOGO_BODY
        self.assertTrue(cov(bx, cy, hw))                       # 红包身左缘
        self.assertFalse(cov(bx + bw / 2, by + 1.5, hw))       # 身内空白

    def test_generator_is_deterministic(self):
        again, svgs_again, _ = bcq.generate()
        for name, raw in self.pngs.items():
            self.assertEqual(again[name], raw, name + " 两次生成字节不一致")

    def test_geometry_matches_design_system(self):
        """v6（41 模块）＋每侧 4 模块静区；标准码与艺术码同版本，只在中心 7×7 掏空并叠图标。"""
        n = self.matrix.n
        self.assertEqual((n, bcq.VERSION, bcq.EC_LEVEL), (41, 6, "H"))
        size = (n + 2 * bcq.QUIET) * bcq.MODULE_PX
        self.assertEqual(size, 980)
        std = self._planes(self.assets["redpacket"]["standard"])
        art = self._planes(self.assets["redpacket"]["artDark"])
        self.assertEqual(std["w"], size)
        self.assertTrue(all(a == 255 for a in std["a"]), "标准码不透明")
        # 以每模块左上角像素取样成模块矩阵
        def modules(planes, dark_test):
            return [[dark_test(planes, (bcq.QUIET + y) * bcq.MODULE_PX, (bcq.QUIET + x) * bcq.MODULE_PX)
                     for x in range(n)] for y in range(n)]
        std_m = modules(std, lambda p, yy, xx: p["r"][yy * size + xx] == 0)      # 1 位灰度：黑=深色模块
        art_m = modules(art, lambda p, yy, xx: p["a"][yy * size + xx] == 255)    # 艺术码：不透明=实心模块
        h0 = (n - bcq.HOLE) // 2
        in_hole = lambda y, x: h0 <= y < h0 + bcq.HOLE and h0 <= x < h0 + bcq.HOLE
        for y in range(n):
            for x in range(n):
                if not in_hole(y, x):
                    self.assertEqual(art_m[y][x], std_m[y][x], "标准码与艺术码在 (%d,%d) 模块不一致" % (y, x))
        self.assertEqual(sum(1 for y in range(n) for x in range(n) if in_hole(y, x)), bcq.HOLE * bcq.HOLE)
        self.assertEqual(h0 * 2 + bcq.HOLE, n, "掏空区居中")
        # 定位图形三角与固定深色模块
        for cy, cx in ((0, 0), (0, n - 7), (n - 7, 0)):
            for dy in range(7):
                for dx in range(7):
                    edge = dy in (0, 6) or dx in (0, 6)
                    core = 2 <= dx <= 4 and 2 <= dy <= 4
                    self.assertEqual(std_m[cy + dy][cx + dx], edge or core, "定位图形 (%d,%d)" % (dy, dx))
        self.assertTrue(std_m[4 * bcq.VERSION + 9][8], "固定深色模块")

    def test_center_logo_geometry_is_the_icon_registry_entry(self):
        """二维码中心红包图标与 ZU_ICONS.redpacket 是同一份几何（单一事实源，防两处漂移）。"""
        icon_src = ICON_SHARD.read_text(encoding="utf-8")
        self.assertIn(bcq.logo_svg_inner(), icon_src)
        self.assertRegex(icon_src, r"\n  redpacket: '" + re.escape(bcq.logo_svg_inner()) + r"',")
        for tag in ("<script", "http://", "https://", "@import", "xlink:href"):
            self.assertNotIn(tag, bcq.logo_svg_inner())

    def test_vector_sources_in_sync(self):
        for name, svg in self.svgs.items():
            path = bcq.SVG_DIR / name
            self.assertTrue(path.exists(), "%s 缺失" % path)
            self.assertEqual(path.read_text(encoding="utf-8"), svg, "%s 与生成器输出不一致" % name)
            self.assertIn('shape-rendering="crispEdges"', svg, "模块 path 用 crispEdges")
            self.assertNotIn("<script", svg)
            self.assertNotIn("http", svg.replace("http://www.w3.org/2000/svg", ""), "SVG 不引用外部资源")


_DECODER_OK, _DECODER_REASON = vqp.decoder_available()


@unittest.skipUnless(_DECODER_OK, _DECODER_REASON or "二维码离线解码器不可用")
class QrPayloadDecodeAcceptanceTest(unittest.TestCase):
    """内容可扫性线：离线解码 payload 逐图逐字符比对（scripts/verify_qr_payloads.py）。

    skip 语义：解码器不可用时整类 NOT RUN/BLOCKED（原因写入 skip 消息）；
    哈希用例（test_png_bytes_match_manifest_sha256）此时仍然独立运行——它通过
    **不代表**解码验收完成，两条证据必须分别陈述。
    """

    EXPECTED_MATRIX = {"total_variants": 105, "gate_total": 63}

    @classmethod
    def setUpClass(cls):
        cls.report = vqp.run_acceptance()

    def test_matrix_full_size_not_shrunk(self):
        """矩阵不缩水：105 变体（9 图 × 980 原图 + 合成/缩放），NOT RUN 必须为空；
        已提交尺寸只有 980（320/196/176/160 是 CSS 展示框，非仓库文件）。"""
        self.assertEqual(self.report["not_run"], [], "存在 NOT RUN 项，矩阵不完整")
        summary = self.report["summary"]
        self.assertEqual(summary["total_variants"], self.EXPECTED_MATRIX["total_variants"])
        self.assertEqual(summary["gate_total"], self.EXPECTED_MATRIX["gate_total"])
        self.assertTrue(self.report["decoder"]["available"])

    def test_gated_variants_all_pass(self):
        """门禁口径（运行时真实配对）：63 个变体全部 PASS。"""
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

    def test_alipay_decodes_exactly_to_raw_payload(self):
        """领红包码：门禁变体逐个精确比较（不是包含关系、不是仅图片存在）。"""
        rows = [v for v in self.report["variants"] if v["kind"] == "redpacket" and v["gate"]]
        self.assertEqual(len(rows), 21)
        for v in rows:
            self.assertEqual(v["decoded"], [ALIPAY_REDPACKET_PAYLOAD], "%s %s %dpx" % (v["style"], v["bg"], v["size"]))

    def test_cross_pairing_reported_informationally(self):
        """交叉配对（运行时不存在的组合）只 INFO 不门禁；结果如实留档，不静默丢弃。"""
        cross = [v for v in self.report["variants"] if not v["gate"]]
        self.assertEqual(len(cross), self.EXPECTED_MATRIX["total_variants"]
                         - self.EXPECTED_MATRIX["gate_total"])
        for v in cross:
            self.assertTrue(v["result"].startswith("INFO-"), v)


if __name__ == "__main__":
    unittest.main()
