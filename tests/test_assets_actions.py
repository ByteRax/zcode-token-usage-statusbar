# -*- coding: utf-8 -*-
"""文件动作的数据层加性扩展：定位符的 `collection` / `file` 与 `content` 的 `file` 模式。

覆盖对象是 `plugins/zcode-token-usage-statusbar/assets_query.py` 的 `ScopeIndex.locator` / `ScopeIndex.content`
（动作分册 §3）：`file` 只在「实体有文件引用副本、路径通过 §7.3 的路径策略、此刻 `lstat` 是常规文件」时给出；
纯引用实体改为读盘判定（缺失 `local_missing`、非常规 `unsupported/not_regular_file`、路径策略拒绝仍 `denied`、
相对 / UNC / 设备路径带 §7.3 标记的 `unsupported`）；`file` 模式整段给出原始字节、不做声明类型与魔数核对、
引用类回 `unavailable/reference_only`、上限 `FILE_MAX_BYTES`（32 MiB）；读取时授权复核对两条路径仍然生效。

写法照 `tests/test_assets_resolver.py` / `tests/test_assets_index.py`：公共底座
`tests/helpers/session_assets_case.py`，数据库一律是 `tests/helpers/session_assets_fixture.py` 的匿名合成库，
不碰真实数据库、不读执行者的真实 HOME；平台能力缺失（symlink / mkfifo）的负例按 `fx.caps` 与 `hasattr`
显式缺席。`changed` 的三种情形（相等 / 不等 / 记录未知）与超限用例（把常量临时调小，不真写 32 MiB）都在。

运行：python3 -B -m unittest tests.test_assets_actions
"""
import base64
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.session_assets_case import FixtureCase, load_modules  # noqa: E402

MODULE = ROOT / "plugins" / "zcode-token-usage-statusbar" / "assets_query.py"


class ActionsCase(FixtureCase):
    """登记默认场景的全部 alpha 会话；需要自定义 part 的用例在用例体里追加后以新代际重开。"""

    TAG = "actions-base"

    def setUp(self):
        super().setUp()
        self.alpha = tuple(name for name in self.fx.sessions if name.startswith("alpha"))
        self.ok(self.open(1, self.members(*self.alpha)))

    def reopen_main(self):
        """只重新登记 alpha-main（换绑成新代际 2）：自定义 part 写进夹具之后用。"""
        self.ok(self.open(2, self.members("alpha-main")))

    def reference(self, name, generation=1):
        """引用集合里名字唯一的实体与其唯一引用。"""
        matches = [item for item in self.items(generation, filter={"collection": "references"})
                   if item["name"] == name]
        self.assertEqual(len(matches), 1, matches)
        refs = self.references(generation, matches[0]["assetId"])
        self.assertEqual(len(refs), 1, refs)
        return matches[0], refs[0]

    def locator(self, asset_id, generation=1):
        return self.payload(self.ok(self.call("locator", generation, assetId=asset_id)))

    def locator_error(self, asset_id, code, reason, generation=1):
        response = self.call("locator", generation, assetId=asset_id)
        self.assertError(response, code, reason)
        return response

    def content(self, asset_id, mode, generation=1):
        return self.payload(self.ok(self.call("content", generation, assetId=asset_id, mode=mode)))


class LocatorFileFieldTests(ActionsCase):
    """`locator` 的加性字段矩阵（动作分册 §3.1）。"""

    TAG = "actions-locator"

    def test_attachments_carry_collection_but_no_file(self):
        """artifact 与 inline data URL 附件没有文件引用副本：只给 `collection`，`file` 缺席。"""
        report = self.by_name(1, "report.md")
        out = self.locator(report["assetId"])
        self.assertEqual(out["kind"], "artifact")
        self.assertEqual(out["collection"], "default")
        self.assertNotIn("file", out)
        inline = self.by_name(1, "pasted-note.txt")          # inline data URL 附件（内嵌字节）
        out = self.locator(inline["assetId"])
        self.assertEqual((out["kind"], out["collection"]), ("inline", "default"))
        self.assertNotIn("file", out)
        self.assertTrue(out["partId"].startswith("part_"))

    def test_inline_full_text_with_a_real_path_stays_inline_and_gets_file(self):
        """@提及的小文本全文内嵌附件（url 是它自己的路径）：`kind` 仍是 `inline`（既有应答不变），
        另给出 `file` 指向磁盘上现在的那个文件——打开 / 定位优先用它，而不是当时的快照。"""
        fx = self.fx
        text = "keep this in sync\n"
        path = fx.real_file("alpha-inline-note", "alpha/inline-note.txt", text)
        fx.inline_text_attachment("alpha-main", path, text)
        fx._con.commit()
        self.reopen_main()
        item = self.by_name(2, "inline-note.txt")
        self.assertEqual(item["storageKind"], "inline")
        out = self.locator(item["assetId"], 2)
        self.assertEqual(sorted(out), ["collection", "file", "kind", "mime", "partId", "suggestedName"])
        self.assertEqual((out["kind"], out["collection"]), ("inline", "default"))
        self.assertEqual(Path(out["file"]["path"]), Path(path))
        self.assertEqual(out["file"]["sizeBytes"], len(text.encode("utf-8")))
        self.assertIs(out["file"]["changed"], False)          # 声明字节数与此刻相等

    def test_existing_reference_carries_file_matching_path(self):
        """纯引用实体且文件在盘上：`kind: "reference"`，`path` 与 `file.path` 是同一个值。"""
        item, ref = self.reference("notes.txt")
        self.assertEqual(ref["availability"], "unknown")      # 缺省不读盘
        path = self.fx.files["alpha-notes"]
        out = self.locator(item["assetId"])
        self.assertEqual((out["kind"], out["collection"]), ("reference", "references"))
        self.assertEqual(Path(out["path"]), Path(path))
        self.assertEqual(out["file"]["path"], out["path"])
        self.assertEqual(out["file"]["sizeBytes"], os.lstat(path).st_size)
        self.assertIs(out["file"]["changed"], False)          # 记录的大小（18）与此刻相等

    def test_changed_flag_truth_table(self):
        """`changed`：记录与此刻不等为真；记录未知（都已知才真）不为真。相等为假在上一条。"""
        item, _ref = self.reference("big.py")
        out = self.locator(item["assetId"])
        self.assertIs(out["file"]["changed"], True)           # 宿主只记了预览的 50 字节，盘上是 300
        self.assertEqual(out["file"]["sizeBytes"], 300)
        fx = self.fx
        path = fx.real_file("alpha-nosize", "alpha/nosize.txt", "grown on disk later")
        fx.message("alpha-main", [("file", {
            "type": "file", "mime": "text/plain", "filename": "nosize.txt", "url": path,
            "source": {"type": "file", "path": path},
            "metadata": {"originalUrl": path, "storageKind": "inline",
                         "preview": {"text": "tiny", "truncated": False}}})])
        fx._con.commit()
        self.reopen_main()
        item, _ref = self.reference("nosize.txt", 2)
        out = self.locator(item["assetId"], 2)
        self.assertIs(out["file"]["changed"], False)          # 没有声明字节数可比：不算已改

    def test_missing_reference_is_local_missing(self):
        """纯引用实体、文件此刻不在：`local_missing`，失败里不出路径。"""
        item, _ref = self.reference("notes.txt")
        path = self.fx.files["alpha-notes"]
        os.remove(path)
        response = self.locator_error(item["assetId"], "local_missing", "local_missing")
        self.assertNotIn(path, json.dumps(response))

    def test_directory_and_fifo_references_are_not_regular(self):
        """纯引用实体、路径此刻是目录 / 管道：`unsupported/not_regular_file`（worker 内部码，由扩展进程映射）。
        目录形态平台无关；管道是 POSIX 专属负例，没有 `os.mkfifo` 的平台缺席。"""
        item, _ref = self.reference("notes.txt")
        path = self.fx.files["alpha-notes"]
        replacements = [("directory", lambda: os.mkdir(path))]
        if hasattr(os, "mkfifo"):
            replacements.append(("fifo", lambda: os.mkfifo(path)))
        self.addCleanup(lambda: (os.rmdir(path) if os.path.isdir(path) and not os.path.islink(path)
                                 else os.remove(path)) if os.path.lexists(path) else None)
        for kind, build in replacements:
            with self.subTest(kind=kind):
                if os.path.isdir(path) and not os.path.islink(path):
                    os.rmdir(path)                    # macOS 对目录 remove 报 EPERM：先拆目录
                elif os.path.lexists(path):
                    os.remove(path)
                build()
                self.locator_error(item["assetId"], "unsupported", "not_regular_file")

    def test_symlinked_reference_is_not_regular(self):
        """纯引用实体、最后一个组件换成符号链接：`lstat` 不跟随，`unsupported/not_regular_file`。"""
        fx = self.fx
        if not fx.caps["symlink"]:
            self.skipTest("此平台不允许创建符号链接，符号链接负例缺席（fx.caps.symlink=False）")
        item, _ref = self.reference("notes.txt")
        path = fx.files["alpha-notes"]
        outside = fx.home / "outside-notes.txt"
        outside.write_bytes(b"current bytes elsewhere")
        os.remove(path)
        os.symlink(str(outside), path)
        self.addCleanup(lambda: os.path.lexists(path) and os.remove(path))
        self.locator_error(item["assetId"], "unsupported", "not_regular_file")

    def test_denied_reference_stays_denied(self):
        """被拒绝清单命中：仍回 `denied` 带清单标记，不出路径；`file` 也不给。"""
        fx = self.fx
        fx.mention("alpha-main", str(fx.home / ".ssh" / "id_rsa"), "-----BEGIN-----")
        fx._con.commit()
        self.reopen_main()
        item, ref = self.reference("id_rsa", 2)
        self.assertEqual((ref["availability"], ref["availabilityReason"]), ("denied", "deny_sensitive_dir"))
        response = self.locator_error(item["assetId"], "denied", "deny_sensitive_dir", 2)
        self.assertNotIn(str(fx.home), json.dumps(response))

    def test_unusable_path_shapes_keep_the_policy_markers(self):
        """相对路径 / UNC / 设备命名空间：`unsupported` 带数据分册 §7.3 的静态标记（字符串判断，平台无关）。"""
        fx = self.fx
        fx.mention("alpha-main", "docs/rel-notes.txt", "relative")
        fx.mention("alpha-main", "//server/share/unc-notes.txt", "unc")
        fx.mention("alpha-main", "\\\\?\\C:\\data\\dev-notes.txt", "device")
        fx._con.commit()
        self.reopen_main()
        for name, reason in (("rel-notes.txt", "relative_path"), ("unc-notes.txt", "unc_path"),
                             ("dev-notes.txt", "device_path")):
            with self.subTest(name=name):
                item, ref = self.reference(name, 2)
                self.assertEqual((ref["availability"], ref["availabilityReason"]), ("unsupported", reason))
                self.locator_error(item["assetId"], "unsupported", reason, 2)


class ContentFileModeTests(ActionsCase):
    """`content {mode: "file"}`（动作分册 §3.2）：整段原始字节、不做类型与魔数核对、上限 `FILE_MAX_BYTES`。"""

    TAG = "actions-content"

    def test_artifact_full_decode_beyond_the_thumbnail_budget(self):
        """artifact 容器超过缩略图源上限 2 MiB、但在 32 MiB 以内：file 模式整段解码给出；缩略图模式同容器超限。"""
        fx = self.fx
        payload = b"\x5a" * (self.aq.THUMB_MAX_BYTES + 4096)
        fx.upload("alpha-main", "big-upload", "big.bin", payload, mime="application/octet-stream")
        fx._con.commit()
        self.reopen_main()
        item = self.by_name(2, "big.bin")
        out = self.content(item["assetId"], "file", 2)
        self.assertEqual(out["state"], "ok")
        self.assertEqual(out["mode"], "file")
        self.assertEqual(out["mime"], "application/octet-stream")
        self.assertEqual(out["sizeBytes"], len(payload))
        self.assertEqual(base64.b64decode(out["data"]), payload)
        self.assertNotIn("width", out)
        self.assertNotIn("height", out)
        self.assertEqual(self.content(item["assetId"], "thumbnail", 2),
                         {"state": "too_large", "reason": "too_large", "mode": "thumbnail"})

    def test_inline_data_url_full_decode(self):
        item = self.by_name(1, "pasted-note.txt")
        payload = b"inline data url attachment\n"
        out = self.content(item["assetId"], "file")
        self.assertEqual((out["state"], out["mode"], out["mime"]), ("ok", "file", "text/plain"))
        self.assertEqual(out["sizeBytes"], len(payload))
        self.assertEqual(base64.b64decode(out["data"]), payload)

    def test_inline_full_text_is_utf8_encoded_whole(self):
        """内嵌全文（小文本附件）按 UTF-8 编码整段给出，非 ASCII 内容不丢字。"""
        fx = self.fx
        text = "第一行\nlínea dos\n"
        path = fx.real_file("alpha-utf8", "alpha/utf8-note.txt", text)
        fx.inline_text_attachment("alpha-main", path, text)
        fx._con.commit()
        self.reopen_main()
        item = self.by_name(2, "utf8-note.txt")
        out = self.content(item["assetId"], "file", 2)
        self.assertEqual((out["state"], out["mode"], out["mime"]), ("ok", "file", "text/plain"))
        encoded = text.encode("utf-8")
        self.assertEqual(out["sizeBytes"], len(encoded))
        self.assertEqual(base64.b64decode(out["data"]), encoded)

    def test_reference_entities_are_reference_only(self):
        """引用类一律回 `unavailable/reference_only`（真实文件走 locator 的 `file`），不读引用文件的内容。"""
        item, _ref = self.reference("notes.txt")
        self.assertEqual(self.content(item["assetId"], "file"),
                         {"state": "unavailable", "reason": "reference_only", "mode": "file"})

    def test_file_budget_is_too_large(self):
        """超限回 `too_large`：把常量临时调小来测（不真写 32 MiB），artifact 容器 / inline data URL / 内嵌全文
        三条路都在上限处拒绝，不返回部分字节冒充成功。"""
        fx = self.fx
        fx.upload("alpha-main", "budget-upload", "budget.bin", b"B" * 40, mime="application/octet-stream")
        fx.inline_text_attachment("alpha-main", "docs/budget.txt", "x" * 40)
        fx._con.commit()
        self.reopen_main()
        with mock.patch.dict(self.aq._CONTENT_BUDGET, {"file": 16}):
            out = self.content(self.by_name(2, "budget.bin")["assetId"], "file", 2)
            self.assertEqual((out["state"], out["reason"], out["mode"]), ("too_large", "too_large", "file"))
            self.assertNotIn("data", out)
            out = self.content(self.by_name(2, "pasted-note.txt")["assetId"], "file", 2)
            self.assertEqual((out["state"], out["reason"]), ("too_large", "too_large"))
            out = self.content(self.by_name(2, "budget.txt")["assetId"], "file", 2)
            self.assertEqual((out["state"], out["reason"]), ("too_large", "too_large"))

    def test_declared_mime_conflicts_are_not_checked(self):
        """声明 image/png 而字节不是图片：file 模式照给原始字节（类型不符由用户自己判断）；
        缩略图模式同一条副本仍按魔数核对拒绝——差分证明 file 模式真的没做核对。"""
        matches = [item for item in self.items(1)
                   if item["sessionId"] == self.fx.sessions["alpha-broken"] and item["availability"] == "available"]
        self.assertEqual(len(matches), 1, matches)
        out = self.content(matches[0]["assetId"], "file")
        self.assertEqual((out["state"], out["mode"], out["mime"]), ("ok", "file", "image/png"))
        self.assertEqual(base64.b64decode(out["data"]), b"not an image at all")
        self.assertEqual(self.content(matches[0]["assetId"], "thumbnail"),
                         {"state": "unsupported_mime", "reason": "unknown_image_format", "mode": "thumbnail"})

    def test_missing_inline_text_is_no_content(self):
        """内嵌全文缺失的附件（没有可给出的字节）：file 模式回 `unavailable/no_content`，不冒充空文件。"""
        fx = self.fx
        fx.message("alpha-main", [("file", {
            "type": "file", "mime": "text/plain", "filename": "empty.txt", "url": "notes/empty.txt",
            "metadata": {"originalUrl": "notes/empty.txt", "storageKind": "inline",
                         "preview": {"truncated": False}}})])
        fx._con.commit()
        self.reopen_main()
        item = self.by_name(2, "empty.txt")
        self.assertEqual((item["availability"], item["availabilityReason"]), ("missing", "no_content"))
        self.assertEqual(self.content(item["assetId"], "file", 2),
                         {"state": "unavailable", "reason": "no_content", "mode": "file"})

    def test_responses_carry_no_paths(self):
        """file 模式的应答（成功与失败）里不出现文件系统路径。"""
        fx = self.fx
        text = "path free payload\n"
        path = fx.real_file("alpha-nopath", "alpha/nopath.txt", text)
        fx.inline_text_attachment("alpha-main", path, text)
        fx._con.commit()
        self.reopen_main()
        responses = [
            self.content(self.by_name(2, "nopath.txt")["assetId"], "file", 2),
            self.content(self.by_name(2, "pasted-note.txt")["assetId"], "file", 2),
            self.content(self.by_name(2, "report.md")["assetId"], "file", 2),
        ]
        item, _ref = self.reference("notes.txt", 2)
        responses.append(self.content(item["assetId"], "file", 2))
        for blob in (json.dumps(response) for response in responses):
            self.assertNotIn(str(fx.home), blob)
            self.assertNotIn(str(fx.work), blob)
            self.assertNotIn("alpha/", blob)


class ProtocolAndAuthorizationTests(ActionsCase):
    """协议接受 `mode: "file"`；读取时授权复核对 `locator` 与 `file` 模式仍然生效。"""

    TAG = "actions-protocol"

    def test_file_mode_is_valid_and_unknown_modes_are_rejected(self):
        report = self.by_name(1, "report.md")
        self.assertEqual(self.content(report["assetId"], "file")["mode"], "file")
        for mode in ("raw", "bytes", ""):
            with self.subTest(mode=repr(mode)):
                self.assertError(self.call("content", 1, assetId=report["assetId"], mode=mode),
                                 "invalid_input", "bad_mode")
        self.assertError(self.call("content", 1, assetId=report["assetId"], mode=7), "invalid_input", "bad_mode")
        self.assertError(self.call("content", 1, assetId=report["assetId"]), "invalid_input", "missing_field")

    def test_authorization_recheck_covers_locator_and_file_mode(self):
        """会话不在授权集合里：locator 与 file 模式都不去那个会话的目录 / part 找，授权恢复即恢复。"""
        index = self.worker.index
        item, notes = self.reference("notes.txt")
        note_ref = index.by_ref_id[notes["refId"]]
        report = self.by_name(1, "report.md")
        report_ref = index.by_ref_id[self.references(1, report["assetId"])[0]["refId"]]
        index.authorized.discard(note_ref.origin_session_id)
        self.assertError(self.call("locator", 1, assetId=item["assetId"]), "unavailable", "not_authorized")
        self.assertEqual(self.content(item["assetId"], "file"),
                         {"state": "unavailable", "reason": "not_authorized", "mode": "file"})
        index.authorized.discard(report_ref.artifact[0])
        self.assertError(self.call("locator", 1, assetId=report["assetId"]), "unavailable", "not_authorized")
        out = self.content(report["assetId"], "file")
        self.assertEqual((out["state"], out["reason"], out["mode"]),
                         ("artifact_missing", "not_authorized", "file"))
        index.authorized.add(note_ref.origin_session_id)
        index.authorized.add(report_ref.artifact[0])
        self.assertEqual(self.locator(item["assetId"])["kind"], "reference")


class FileActionStaticTests(unittest.TestCase):
    """模块静态契约（动作分册 §3.2）：上限常量、模式枚举。"""

    @classmethod
    def setUpClass(cls):
        cls.aq, _fixture = load_modules("actions-static")

    def test_file_max_bytes_is_the_specified_constant(self):
        self.assertEqual(self.aq.FILE_MAX_BYTES, 32 * 1024 * 1024)
        self.assertIs(self.aq._CONTENT_BUDGET["file"], self.aq.FILE_MAX_BYTES)   # 代码引用常量，不另写数字
        self.assertIn("file", self.aq._MODES)


HOME_WIN = r"C:\Users\w"


class WinabClassifyPathTests(unittest.TestCase):
    """`classify_reference_path` 的 win32 形态标记（数据分册 §7.3；动作分册 §5.2 引用同一份策略）。

    纯字符串判断：home 与被测路径用同族字面量，在哪个平台上跑结果都一致；APPDATA / LOCALAPPDATA
    隔离掉，Windows 凭据目录规则只对显式注入的 env 生效（写法照 tests/test_assets_resolver.py）。
    相对 / UNC / 设备 / 备用数据流的对抗矩阵在 tests/test_assets_resolver.py 已有；这里从文件动作链的
    视角钉 win32 补充形态：正斜杠写法的设备命名空间、盘符相对路径、盘符正斜杠形态的规范化、保留设备名
    的现状（策略没有保留名标记：命中敏感清单照拒、其余放行）、逐段尾点尾空格归一。
    """

    @classmethod
    def setUpClass(cls):
        cls.aq, _fixture = load_modules("actions-winab-static")

    def setUp(self):
        patcher = mock.patch.dict(os.environ, {"APPDATA": "", "LOCALAPPDATA": ""}, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)

    def classify(self, path, home=HOME_WIN, env=None):
        return self.aq.classify_reference_path(path, home=home, env=env if env is not None else {})

    def test_win32_unsupported_form_markers(self):
        """反斜杠相对、盘符相对、UNC、设备命名空间（含正斜杠写法）→ unsupported 带静态标记，不出路径。"""
        for path, reason in (
                ("docs\\rel-notes.txt", "relative_path"),
                ("C:notes.txt", "relative_path"),           # 盘符后没有分隔符：盘符相对，不是 win 绝对形态
                (r"\\server\share\x.txt", "unc_path"),
                ("//server/share/x.txt", "unc_path"),
                (r"\\?\C:\data\x.txt", "device_path"),
                (r"\\.\C:\data\x.txt", "device_path"),
                ("//?/C:/data/x.txt", "device_path"),       # 正斜杠写法的设备命名空间同样要认出
                ("//./C:/data/x.txt", "device_path"),
        ):
            with self.subTest(path=path):
                result = self.classify(path)
                self.assertEqual(result["state"], "unsupported")
                self.assertEqual(result["reason"], reason)
                self.assertIsNone(result["path"])

    def test_alternate_data_stream_marker(self):
        """盘符之后还带冒号只会是备用数据流：读到的是流不是那个文件 → unsupported/invalid_path。"""
        for path in (r"C:\data\notes.txt:hidden", "C:/data/key.pem::$DATA"):
            with self.subTest(path=path):
                self.assertEqual(self.classify(path),
                                 {"state": "unsupported", "path": None, "reason": "invalid_path"})

    def test_forward_slash_drive_form_is_win_absolute_and_normalized(self):
        """正斜杠的盘符路径同样是 win 绝对形态：反斜杠折成正斜杠、盘符大写、其余大小写保留。"""
        self.assertEqual(self.classify("c:/users/w/notes.txt"),
                         {"state": "ok", "path": "C:/users/w/notes.txt", "reason": None})

    def test_reserved_device_names_have_no_dedicated_marker(self):
        """保留设备名在数据层策略里没有专用标记（数据分册 §7.3 的清单没有这一条；主进程赎回侧的
        win32 规则才拒它）：命中敏感清单照拒，其余按 ok 放行——真去读时文件系统自己会失败。
        钉现状防无声变化：将来若给策略加保留名标记，这些断言就是要有意更新的事实。"""
        self.assertEqual(self.classify(r"C:\Users\w\con.pem")["reason"], "deny_sensitive_file")
        for path in (r"C:\Users\w\con.txt", r"C:\Users\w\nul", r"C:\data\com1.db"):
            self.assertEqual(self.classify(path)["state"], "ok", path)

    def test_trailing_dots_and_spaces_are_stripped_per_segment(self):
        """Windows 会吞掉每段末尾的点与空格：比对键逐段归一，`.env.` 就是 `.env`、`.ssh. ` 就是 `.ssh`。"""
        self.assertEqual(self.classify(r"C:\Users\w\.env.")["reason"], "deny_sensitive_file")
        self.assertEqual(self.classify(r"C:\Users\w\.ssh. \id_rsa. ")["reason"], "deny_sensitive_dir")


class WinabLocatorWinFormTests(ActionsCase):
    """locator 视角的 win32 形态标记（动作分册 §3.1：形态不支持带数据分册 §7.3 的静态标记）。

    在既有「相对 / UNC / 设备」用例（`LocatorFileFieldTests`）之外，补备用数据流、正斜杠设备命名空间
    与跨族路径三条；路径是纯字符串，夹具不要求它们真实存在。备用数据流与设备命名空间在哪个宿主上都拒；
    跨族与否取决于宿主 home 的形态（合成库的临时目录）：POSIX 宿主上带盘符的 Windows 引用路径按跨族拒绝，
    Windows 宿主上它与宿主同族、照常过策略——两种宿主各钉各的事实，用例在哪个平台跑都不静默。
    """

    TAG = "actions-winab-locator"

    def test_ads_device_and_cross_family_markers_through_locator(self):
        fx = self.fx
        fx.mention("alpha-main", "C:/data/ads-notes.txt:hidden", "ads")
        fx.mention("alpha-main", "//?/C:/data/dev2-notes.txt", "device")
        fx.mention("alpha-main", "C:/data/winref-notes.txt", "cross-family")
        fx._con.commit()
        self.reopen_main()
        for name, reason in (("ads-notes.txt:hidden", "invalid_path"),
                             ("dev2-notes.txt", "device_path")):
            with self.subTest(name=name):
                item, ref = self.reference(name, 2)
                self.assertEqual((ref["availability"], ref["availabilityReason"]), ("unsupported", reason))
                self.locator_error(item["assetId"], "unsupported", reason, 2)
        item, ref = self.reference("winref-notes.txt", 2)
        if self.aq._path_form(str(self.fx.home)) == "win":
            with self.subTest(name="winref-notes.txt", host="win32"):
                # 与宿主同族：策略放行，索引期不读盘（缺省 unknown、不带原因）；locator 读盘判定路径不存在
                self.assertEqual(ref["availability"], "unknown")
                self.assertNotIn("availabilityReason", ref)
                self.locator_error(item["assetId"], "local_missing", "local_missing", 2)
        else:
            with self.subTest(name="winref-notes.txt", host="posix"):
                self.assertEqual((ref["availability"], ref["availabilityReason"]),
                                 ("unsupported", "cross_family_path"))
                self.locator_error(item["assetId"], "unsupported", "cross_family_path", 2)


if __name__ == "__main__":
    unittest.main()
