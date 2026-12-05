# -*- coding: utf-8 -*-
"""pet_atlas_qa.py 的回归：用合成夹具（无角色素材）验证 QA 报告的各项判定。

- 子进程方式跑 `python3 -I scripts/pet_atlas_qa.py`，环境只保留启动必需项
  （不透传 ZCODE_* / PYTHON*），临时目录自建并在用例内清理（不用 mkstemp/mkdtemp）。
- 攻击 ZIP 变体由 tests/helpers/pet_atlas_fixture.py 提供，D 的 ZIP 测试直接 import 同源函数。
- 真实开发包复验是可选用例：只有环境变量 `ZUSAGE_PET_ATLAS_FIXTURE` 指向包含
  `assets/glm-girl-v{1,2}` 的本地开发包时才跑；路径不写入仓库。
"""
import json
import os
import shutil
import hashlib
import io
import subprocess
import sys
import tempfile
import unittest
from uuid import uuid4
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
QA = REPO / "scripts" / "pet_atlas_qa.py"
# 进程启动与临时目录定位要用的变量；其余（ZCODE_*、PYTHON* 等）一律不透传
KEEP_ENV = ("PATH", "SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0

if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

try:
    from tests.helpers import pet_atlas_fixture as fx
except ImportError:  # 直接把 tests/ 当 top-level 运行时的回退
    from helpers import pet_atlas_fixture as fx  # type: ignore

try:
    import PIL  # noqa: F401
    HAS_PIL = True
    PIL_SITE = os.path.dirname(os.path.dirname(PIL.__file__))
except ImportError:
    HAS_PIL = False
    PIL_SITE = None


class PetAtlasQaBase(unittest.TestCase):
    def setUp(self):
        base = os.path.join(tempfile.gettempdir(), "zusage-pet-qa", str(os.getpid()))
        self.tmp = os.path.join(base, uuid4().hex)
        os.makedirs(self.tmp)
        self.addCleanup(shutil.rmtree, base, True)

    def run_qa(self, *args, env_extra=None, no_site=False):
        env = {k: os.environ[k] for k in KEEP_ENV if k in os.environ}
        if env_extra:
            env.update(env_extra)
        # no_site：加 -S 不加载 site-packages，模拟「解释器里也没装 Pillow」（CI 与部分开发机全局装有 Pillow，
        # 不加这一开关时「缺 Pillow」用例在那里的前提不成立——2026-12-02 CI 三平台红）
        cmd = [sys.executable, "-I"] + (["-S"] if no_site else []) + [str(QA)]
        if PIL_SITE and not no_site:
            cmd += ["--pil-path", PIL_SITE]
        cmd += list(args)
        return subprocess.run(cmd, capture_output=True, cwd=str(REPO), env=env,
                              timeout=180, creationflags=NO_WINDOW)

    def run_qa_json(self, *args, env_extra=None):
        """以 --json 文件方式跑并解析报告；返回 (proc, report_dict)。"""
        out = os.path.join(self.tmp, "qa-report.json")
        proc = self.run_qa(*(list(args) + ["--json", out]), env_extra=env_extra)
        self.assertTrue(os.path.exists(out), "QA 必须写出报告文件：%s" % proc.stderr[-300:])
        with open(out, "r", encoding="utf-8") as fh:
            return proc, json.load(fh)

    def run_ext(self, sidecar_path, extra=()):
        """以 --ext 模式跑扩展 sidecar QA；返回 (proc, report_dict)。"""
        return self.run_qa_json("--ext", sidecar_path, *extra)


@unittest.skipUnless(HAS_PIL, "Pillow not available for atlas decoding")
class PetAtlasQaDirTests(PetAtlasQaBase):
    def test_v1_dir_package_ok(self):
        root = os.path.join(self.tmp, "pkg-v1")
        fx.write_package_dir(root, 1)
        proc, rep = self.run_qa_json(root)
        self.assertEqual(proc.returncode, 0, proc.stderr[-300:])
        self.assertTrue(rep["ok"])
        inp = rep["inputs"][0]
        self.assertEqual(inp["atlas"]["magic"], "PNG")
        self.assertEqual(inp["atlas"]["derivedVersion"], 1)
        self.assertEqual(inp["atlas"]["usedCount"], 57)
        self.assertEqual(inp["atlas"]["expectedUsed"], 57)
        self.assertEqual(inp["manifest"]["declaredVersion"], 1)
        self.assertEqual(inp["atlas"]["clippedCells"], [])
        self.assertEqual(inp["atlas"]["unusedNonEmpty"], [])
        # 夹具色块 bbox 恒 (20,30,150,190)：锚点可精确断言
        anchor = inp["atlas"]["anchor"]
        self.assertEqual(anchor["bottomModeY1"], 190)
        self.assertEqual(anchor["maxBottomDeviationPx"], 0)
        self.assertEqual(anchor["centerMeanX"], 85.0)

    def test_v2_dir_package_ok_with_look_rows(self):
        root = os.path.join(self.tmp, "pkg-v2")
        fx.write_package_dir(root, 2)
        proc, rep = self.run_qa_json(root)
        self.assertEqual(proc.returncode, 0)
        atlas = rep["inputs"][0]["atlas"]
        self.assertEqual(atlas["derivedVersion"], 2)
        self.assertEqual(atlas["usedCount"], 73)
        self.assertEqual(atlas["manifest_declared"] if "manifest_declared" in atlas else
                         rep["inputs"][0]["manifest"]["declaredVersion"], 2)
        self.assertEqual(rep["inputs"][0]["manifest"]["declaredVersion"], 2)
        self.assertEqual(atlas["actions"]["idle"]["frames"], 6)
        self.assertEqual(atlas["actions"]["failed"]["frames"], 8)
        self.assertEqual(len(atlas["actions"]), 9)

    def test_pair_first9_rows_identical(self):
        d1 = os.path.join(self.tmp, "pair-v1")
        d2 = os.path.join(self.tmp, "pair-v2")
        fx.build_pair_dirs(d1, d2)
        proc, rep = self.run_qa_json(d1, d2)
        self.assertEqual(proc.returncode, 0)
        self.assertTrue(rep["pair"]["first9RowsIdentical"])

    def test_declared_version_mismatch_rejected(self):
        root = os.path.join(self.tmp, "bad-version")
        fx.write_package_dir(root, 1, declare_version=2)
        proc, rep = self.run_qa_json(root)
        self.assertEqual(proc.returncode, 1)
        self.assertFalse(rep["ok"])
        joined = json.dumps(rep)
        self.assertIn("version_mismatch", joined)

    def test_clipped_used_cell_detected(self):
        root = os.path.join(self.tmp, "clipped")
        fx.write_package_dir(root, 1, clip_cells={(0, 2)})
        proc, rep = self.run_qa_json(root)
        self.assertEqual(proc.returncode, 1)
        clipped = rep["inputs"][0]["atlas"]["clippedCells"]
        self.assertEqual([c for c in clipped if (c["row"], c["col"]) == (0, 2)], clipped)

    def test_empty_used_cell_detected(self):
        root = os.path.join(self.tmp, "empty")
        fx.write_package_dir(root, 1, empty_cells={(3, 1)})
        proc, rep = self.run_qa_json(root)
        self.assertEqual(proc.returncode, 1)
        joined = json.dumps(rep)
        self.assertIn("empty_used_cells", joined)

    def test_unused_nonempty_rejected_but_row0col6_tolerated(self):
        root_bad = os.path.join(self.tmp, "unused-bad")
        fx.write_package_dir(root_bad, 2, unused_nonempty={(0, 7)})
        proc, rep = self.run_qa_json(root_bad)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("nonempty_unused_cells", json.dumps(rep))
        root_ok = os.path.join(self.tmp, "unused-tolerated")
        fx.write_package_dir(root_ok, 2, unused_nonempty={(0, 6)})
        proc2, rep2 = self.run_qa_json(root_ok)
        self.assertEqual(proc2.returncode, 0)
        tolerated = [e for e in rep2["inputs"][0]["atlas"]["unusedNonEmpty"] if e["tolerated"]]
        self.assertEqual(len(tolerated), 1)

    def test_alpha_band_stats_when_faint_pixels_present(self):
        root = os.path.join(self.tmp, "alpha-edge")
        fx.write_package_dir(root, 1, alpha_edge=True)
        proc, rep = self.run_qa_json(root)
        self.assertEqual(proc.returncode, 0)
        self.assertGreater(rep["inputs"][0]["atlas"]["alphaBand1to7Px"], 0)

    def test_animated_png_claim_flagged(self):
        root = os.path.join(self.tmp, "apng")
        os.makedirs(root)
        with open(os.path.join(root, "spritesheet.png"), "wb") as fh:
            fh.write(fx.png_header_bytes(with_actl=True, actl_frames=2))
        with open(os.path.join(root, "pet.json"), "wb") as fh:
            fh.write(fx.manifest_bytes(version=1))
        proc, rep = self.run_qa_json(root)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("atlas_is_animated", json.dumps(rep))

    def test_fake_webp_header_reported_without_crash(self):
        root = os.path.join(self.tmp, "fakewebp")
        os.makedirs(root)
        with open(os.path.join(root, "spritesheet.webp"), "wb") as fh:
            fh.write(fx.webp_header_bytes("vp8x"))
        with open(os.path.join(root, "pet.json"), "wb") as fh:
            fh.write(fx.manifest_bytes(spritesheet_path="spritesheet.webp"))
        proc, rep = self.run_qa_json(root)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("atlas", json.dumps(rep))
        self.assertNotIn(b"Traceback", proc.stderr)


@unittest.skipUnless(HAS_PIL, "Pillow not available for atlas decoding")
class PetAtlasQaZipTests(PetAtlasQaBase):
    def test_valid_zip_ok(self):
        zpath = os.path.join(self.tmp, "valid.zip")
        names = fx.make_valid_zip(zpath)
        proc, rep = self.run_qa_json(zpath)
        self.assertEqual(proc.returncode, 0, proc.stderr[-300:])
        inp = rep["inputs"][0]
        self.assertEqual(inp["kind"], "zip")
        self.assertEqual(inp["atlas"]["usedCount"], 73)
        self.assertEqual([e["name"] for e in inp["zip"]["entries"]],
                         [names["manifest"], names["atlas"]])
        self.assertTrue(all(e["crcOk"] for e in inp["zip"]["entries"]))
        self.assertEqual(inp["zip"]["errors"], [])

    def _zip_case(self, maker, expect_error):
        zpath = os.path.join(self.tmp, maker.__name__ + ".zip")
        maker(zpath)
        proc, rep = self.run_qa_json(zpath)
        joined = json.dumps(rep)
        if expect_error:
            self.assertEqual(proc.returncode, 1)
            self.assertFalse(rep["ok"])
        return proc, rep, joined

    def test_bad_crc_detected(self):
        proc, rep, joined = self._zip_case(fx.make_bad_crc_zip, True)
        self.assertIn("entry_crc_or_read_error", joined)
        self.assertTrue(rep["inputs"][0]["zip"]["crcErrors"])

    def test_duplicate_names_detected(self):
        proc, rep, joined = self._zip_case(fx.make_duplicate_names_zip, True)
        self.assertIn("duplicate_entry_names", joined)
        self.assertEqual(len(rep["inputs"][0]["zip"]["duplicateNames"]), 1)

    def test_case_collision_detected(self):
        proc, rep, joined = self._zip_case(fx.make_case_collision_zip, True)
        self.assertIn("casefold_entry_collisions", joined)

    def test_traversal_name_detected(self):
        proc, rep, joined = self._zip_case(fx.make_traversal_zip, True)
        self.assertIn("path_traversal", joined)
        self.assertIn("suspect_entry_names", joined)

    def test_symlink_entry_detected(self):
        proc, rep, joined = self._zip_case(fx.make_symlink_zip, True)
        self.assertIn("symlink_entries", joined)

    def test_encrypted_entry_detected(self):
        proc, rep, joined = self._zip_case(fx.make_encrypted_zip, True)
        self.assertIn("encrypted_entries", joined)

    def test_bomb_ratio_flagged_as_warning_not_crash(self):
        proc, rep, joined = self._zip_case(fx.make_bomb_zip, False)
        self.assertIn("high_compression_ratio_entries", joined)
        self.assertNotIn(b"Traceback", proc.stderr)


class PetAtlasQaCliTests(PetAtlasQaBase):
    def test_missing_pillow_clear_error_no_traceback(self):
        proc = self.run_qa(os.path.join(self.tmp, "whatever.zip"),
                           "--pil-path", os.path.join(self.tmp, "no-site"), no_site=True)
        self.assertEqual(proc.returncode, 2)
        err = proc.stderr.decode("utf-8", "replace")
        self.assertIn("Pillow", err)
        self.assertNotIn("Traceback", err)

    def test_stdout_report_is_pure_utf8_json(self):
        if not HAS_PIL:
            self.skipTest("Pillow not available")
        root = os.path.join(self.tmp, "stdout-pkg")
        fx.write_package_dir(root, 1)
        proc = self.run_qa(root)
        self.assertEqual(proc.returncode, 0)
        rep = json.loads(proc.stdout.decode("utf-8"))
        self.assertTrue(rep["ok"])
        self.assertEqual(rep["inputs"][0]["atlas"]["usedCount"], 57)


class FixtureBasicsTests(unittest.TestCase):
    """夹具自身的行为契约（纯标准库断言，不依赖 Pillow）。"""

    def test_png_magic_and_manifest_roundtrip(self):
        png, w, h = fx.atlas_png_bytes(2)
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual((w, h), fx.SIZE_V2)
        m = json.loads(fx.manifest_bytes(version=2).decode("utf-8"))
        self.assertEqual(m["spriteVersionNumber"], 2)
        self.assertEqual(m["spritesheetPath"], "spritesheet.png")

    def test_webp_header_variants(self):
        self.assertEqual(fx.webp_header_bytes("not_webp")[8:12], b"JUNK")
        for variant in ("vp8x", "vp8", "vp8l"):
            head = fx.webp_header_bytes(variant)
            self.assertEqual(head[:4], b"RIFF")
            self.assertEqual(head[8:12], b"WEBP")
        animated = fx.webp_header_bytes("vp8x", animation=True)
        self.assertEqual(animated[20] & 0x02, 0x02)  # VP8X payload 首字节含动画位
        static = fx.webp_header_bytes("vp8x")
        self.assertEqual(static[20] & 0x02, 0x00)

    def test_zip_archive_is_parseable_by_stdlib(self):
        import io
        import zipfile
        data = fx.zip_archive_bytes([("a/pet.json", b"{}"), ("a/spritesheet.png", b"x" * 200)])
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            self.assertEqual(sorted(zf.namelist()), ["a/pet.json", "a/spritesheet.png"])
            self.assertIsNone(zf.testzip())


class RealPackageOptionalTests(PetAtlasQaBase):
    """真实开发包复验：仅当 ZUSAGE_PET_ATLAS_FIXTURE 指向本地开发包根时才跑。"""

    def test_real_glm_girl_pair(self):
        root = os.environ.get("ZUSAGE_PET_ATLAS_FIXTURE")
        if not root:
            self.skipTest("ZUSAGE_PET_ATLAS_FIXTURE not set (real dev package optional)")
        d1 = os.path.join(root, "assets", "glm-girl-v1")
        d2 = os.path.join(root, "assets", "glm-girl-v2")
        if not (os.path.isdir(d1) and os.path.isdir(d2)):
            self.skipTest("fixture root lacks assets/glm-girl-v{1,2}")
        proc, rep = self.run_qa_json(d1, d2)
        self.assertEqual(proc.returncode, 0, proc.stderr[-300:])
        self.assertTrue(rep["ok"], json.dumps(rep["inputs"][0]["errors"]))
        a1, a2 = rep["inputs"][0]["atlas"], rep["inputs"][1]["atlas"]
        self.assertEqual(a1["magic"], "WEBP")
        self.assertEqual(a2["magic"], "WEBP")
        self.assertEqual(a1["usedCount"], 57)
        self.assertEqual(a2["usedCount"], 73)
        self.assertTrue(a1["clippedCells"] == a2["clippedCells"] == [])
        self.assertTrue(rep["pair"]["first9RowsIdentical"])
        self.assertEqual(a2["anchor"]["bottomModeY1"], 182)
        self.assertEqual(a2["anchor"]["centerMeanX"], 100.2)


# ------------------------------------------------------------- 扩展 sidecar QA（--ext）
# 规格 smart-pet-animations.md（git 历史） §5：受信动画扩展夹具（无角色素材，全合成色块）。
# 夹具不变量：所有在用格共享同一底色 + 格内唯一位置白标记 → 逐字节互异、主色可投票、
# 单动作跨帧主色一致（想制造漂移/重复/空白由用例显式破坏）。

EXT_CW, EXT_CH = 192, 208
EXT_GRID = (2, 2)
EXT_BASE_FILL = (52, 120, 190)


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _ext_rows(blocks, grid=EXT_GRID):
    """blocks: {(col,row): {"box": (x0,y0,x1,y1), "fill": (r,g,b), "tag": (tx,ty)}}
    未列出的格全透明；白色 4px 标记让同底色格仍逐字节互异。返回 (width, height, rows)。"""
    cols, rws = grid
    width, height = cols * EXT_CW, rws * EXT_CH
    blank = bytes(width * 4)
    rows = [bytearray(blank) for _ in range(height)]
    for (c, r), spec in blocks.items():
        gx, gy = c * EXT_CW, r * EXT_CH
        x0, y0, x1, y1 = spec["box"]
        fill = bytes(tuple(spec["fill"]) + (255,))
        for yy in range(y0, y1):
            rows[gy + yy][gx * 4 + x0 * 4: gx * 4 + x1 * 4] = fill * (x1 - x0)
        tx, ty = spec["tag"]
        tag = bytes((255, 255, 255, 255)) * 4
        for yy in range(ty, ty + 4):
            rows[gy + yy][gx * 4 + tx * 4: gx * 4 + tx * 4 + 16] = tag
    return width, height, rows


def _ext_default_blocks(grid=EXT_GRID, box=(40, 60, 150, 170)):
    """每格同底色 + 唯一标记位：默认字节互异、主色占比极高（不触发弱身份）。"""
    cols, rws = grid
    out = {}
    for c in range(cols):
        for r in range(rws):
            out[(c, r)] = {"box": box, "fill": EXT_BASE_FILL,
                           "tag": (20 + (c * 24) % 140, 30 + (r * 16) % 90)}
    return out


def _ext_sidecar(atlas_sha, grid=EXT_GRID, action_frames=None, width=None, height=None):
    """构造受信扩展 sidecar：actions 覆盖 9 事件 + 6 余额 + 睡眠一套；可覆写单动作帧表。"""
    cols, rws = grid
    actions = {
        "bob-in": {"frames": [[0, 0, 120], [1, 0, 160]]},
        "bob-loop": {"frames": [[0, 1, 640]]},
        "bob-out": {"frames": [[1, 1, 180]]},
    }
    if action_frames:
        actions.update(action_frames)
    names = ["thinking", "typing", "building", "compacting", "subagent", "result",
             "waiting", "success", "error"]
    events = dict(zip(names, ["bob-in", "bob-loop", "bob-out"] + ["bob-in"] * 6))
    balance = ["bob-in", "bob-loop", "bob-out"] + ["bob-loop"] * 3
    return {
        "schemaVersion": 1,
        "petKey": "local-anim-qa",
        "requirePackage": {"sha256": "a" * 64},
        "atlas": {"path": "anim-atlas.png", "sha256": atlas_sha,
                  "width": width if width is not None else cols * EXT_CW,
                  "height": height if height is not None else rws * EXT_CH,
                  "cellWidth": EXT_CW, "cellHeight": EXT_CH, "cols": cols, "rows": rws},
        "actions": actions,
        "animations": {
            "sleep": [{"id": "crouch", "start": ["bob-in"], "loop": ["bob-loop"], "end": ["bob-out"]}],
            "balance": balance,
            "events": events
        }
    }


@unittest.skipUnless(HAS_PIL, "Pillow not available for atlas decoding")
class PetAtlasQaExtTests(PetAtlasQaBase):
    def _write_ext(self, blocks=None, grid=EXT_GRID, action_frames=None,
                   width=None, height=None, atlas_sha=None):
        d = os.path.join(self.tmp, "ext-pkg")
        os.makedirs(d, exist_ok=True)
        if blocks is None:
            blocks = _ext_default_blocks(grid)
        w, h, rows = _ext_rows(blocks, grid)
        png = fx.save_png(os.path.join(d, "anim-atlas.png"), w, h, rows)
        sidecar = _ext_sidecar(atlas_sha if atlas_sha is not None else _sha(png),
                               grid=grid, action_frames=action_frames,
                               width=width, height=height)
        spath = os.path.join(d, "pet-animations.json")
        with open(spath, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(sidecar))
        return spath, png

    def test_ext_package_ok(self):
        spath, _ = self._write_ext()
        proc, rep = self.run_ext(spath)
        self.assertEqual(proc.returncode, 0, proc.stderr[-300:])
        self.assertTrue(rep["ok"], json.dumps(rep["ext"]["errors"]))
        self.assertEqual(rep["mode"], "ext")
        self.assertEqual(rep["ext"]["petKey"], "local-anim-qa")
        self.assertEqual(rep["ext"]["totals"]["frames"], 4)
        self.assertEqual(rep["ext"]["actions"]["bob-in"]["frames"], 2)
        ident = rep["ext"]["actions"]["bob-in"]["identity"]
        self.assertIsNotNone(ident)
        self.assertEqual(ident["driftFrames"], [])

    def test_ext_blank_frame_detected(self):
        blocks = _ext_default_blocks()
        blocks.pop((0, 0))          # bob-in 第一帧引用空格
        spath, _ = self._write_ext(blocks=blocks)
        proc, rep = self.run_ext(spath)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("ext_blank_frame", json.dumps(rep["ext"]["errors"]))

    def test_ext_duplicate_adjacent_frames_detected(self):
        blocks = _ext_default_blocks()
        # bob-in 帧引用 = (row0,col0) + (row1,col0)；让 (col0,row1) 与 (col0,row0) 逐字节相同
        blocks[(0, 1)] = dict(blocks[(0, 0)])
        spath, _ = self._write_ext(blocks=blocks)
        proc, rep = self.run_ext(spath)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("ext_duplicate_frames", json.dumps(rep["ext"]["errors"]))

    def test_ext_clipped_frame_detected(self):
        blocks = _ext_default_blocks()
        blocks[(0, 1)]["box"] = (0, 60, 150, 170)   # 左触边 → 裁切
        spath, _ = self._write_ext(blocks=blocks)
        proc, rep = self.run_ext(spath)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("ext_clipped_frame", json.dumps(rep["ext"]["errors"]))

    def test_ext_identity_drift_detected(self):
        blocks = _ext_default_blocks()
        blocks[(0, 1)]["fill"] = (250, 40, 40)      # bob-in 第二帧（col0,row1）换主色 → 漂移
        spath, _ = self._write_ext(blocks=blocks)
        proc, rep = self.run_ext(spath)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("ext_identity_drift", json.dumps(rep["ext"]["errors"]))
        self.assertEqual(rep["ext"]["actions"]["bob-in"]["identity"]["driftFrames"], [1])

    def test_ext_weak_identity_warning_only(self):
        # bob-loop 引用 (row0,col1)：覆写成四条竖条纹（各约 25% 不透明像素）
        # → 主色占比 < 0.34：只发 ext_weak_identity 警告，整体仍 ok（单帧动作无漂移）。
        spath, _ = self._write_ext()
        atlas_path = os.path.join(os.path.dirname(spath), "anim-atlas.png")
        with open(atlas_path, "rb") as fh:
            png = fh.read()
        from PIL import Image
        with Image.open(io.BytesIO(png)) as im:
            rgba = im.convert("RGBA")
        gx = EXT_CW   # col1 起点
        stripes = [((200, 30, 30), 40, 62), ((30, 200, 30), 62, 92),
                   ((30, 30, 200), 92, 122), ((200, 200, 30), 122, 150)]
        for rgb, x0, x1 in stripes:
            for yy in range(60, 170):
                for xx in range(x0, x1):
                    rgba.putpixel((gx + xx, yy), rgb + (255,))
        buf = io.BytesIO()
        rgba.save(buf, "PNG")
        png2 = buf.getvalue()
        with open(atlas_path, "wb") as fh:
            fh.write(png2)
        with open(spath, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(_ext_sidecar(_sha(png2))))
        proc, rep = self.run_ext(spath)
        joined = json.dumps(rep)
        self.assertNotIn("ext_identity_drift", joined)
        self.assertIn("ext_weak_identity", joined)
        self.assertEqual(proc.returncode, 0, joined[:300])

    def test_ext_geometry_and_atlas_sha_mismatch(self):
        spath, _ = self._write_ext(width=770)
        proc, rep = self.run_ext(spath)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("ext_bad_atlas", json.dumps(rep["ext"]["errors"]))
        spath2, _ = self._write_ext(atlas_sha="b" * 64)
        proc2, rep2 = self.run_ext(spath2)
        self.assertEqual(proc2.returncode, 1)
        self.assertIn("ext_atlas_sha_mismatch", json.dumps(rep2["ext"]["errors"]))

    def test_ext_sidecar_sha_pin(self):
        spath, _ = self._write_ext()
        with open(spath, "rb") as fh:
            good = _sha(fh.read())
        proc, rep = self.run_ext(spath, extra=("--ext-sha", good))
        self.assertEqual(proc.returncode, 0, proc.stderr[-300:])
        self.assertEqual(rep["ext"]["sidecarSha256"], good)
        proc2, rep2 = self.run_ext(spath, extra=("--ext-sha", "c" * 64))
        self.assertEqual(proc2.returncode, 1)
        self.assertIn("ext_sidecar_sha_mismatch", json.dumps(rep2["ext"]["errors"]))


@unittest.skipUnless(HAS_PIL, "Pillow not available for atlas decoding")
class PetAtlasQaRealExtTests(PetAtlasQaBase):
    """真实受信扩展（src/pet/15-anim-ext-asset.cjs 内嵌）的整包 QA：解出字节跑 --ext 全检。"""

    def test_real_builtin_extension_passes_ext_qa(self):
        asset = REPO / "src" / "pet" / "15-anim-ext-asset.cjs"
        if not asset.exists():
            self.skipTest("15-anim-ext-asset.cjs 尚未产出")
        import base64
        import re
        src = asset.read_text(encoding="utf-8")
        m_b64 = re.search(r'const PET_ANIM_EXT_ASSET_B64 =\s*"([^"]+)"', src, re.S)
        m_sc = re.search(r'const PET_ANIM_EXT_SIDECAR_JSON =\n  "((?:[^"\\]|\\.)*)"', src, re.S)
        if not m_b64 or not m_sc:
            self.skipTest("15 分片里找不到内嵌字节")
        d = os.path.join(self.tmp, "real-ext")
        os.makedirs(d)
        with open(os.path.join(d, "anim-ext.webp"), "wb") as fh:
            fh.write(base64.b64decode(m_b64.group(1)))
        sc_raw = m_sc.group(1).replace('\\"', '"')
        spath = os.path.join(d, "pet-animations.json")
        with open(spath, "w", encoding="utf-8") as fh:
            fh.write(sc_raw)
        proc, rep = self.run_ext(spath)
        self.assertEqual(proc.returncode, 0, proc.stderr[-300:])
        self.assertTrue(rep["ok"], json.dumps(rep["ext"]["errors"]))
        self.assertEqual(rep["ext"]["petKey"], "local-glm-girl")
        self.assertEqual(rep["ext"]["totals"], {"actions": 23, "frames": 72})
        # 身份一致：无漂移硬错误；主色族占比（模式色 RGB 距离 <=40）全部高于阈值，无弱身份警告
        self.assertNotIn("ext_identity_drift", json.dumps(rep["ext"]["errors"]))
        self.assertEqual(rep["ext"]["warnings"], [])


if __name__ == "__main__":
    unittest.main()
