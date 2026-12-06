# -*- coding: utf-8 -*-
"""会话资源中心数据层的归类、索引、列表与内容测试。

覆盖：FilePart 归类矩阵（纯函数）、真库形态在索引里的投影、去重与实体键、投影不带路径、计数、筛选、排序、keyset
分页与游标绑定、不透明 ID、四种内容模式与各项预算、引用的核对与定位符，以及模块的静态契约（SQL 全是常量、
只读、预算常量、错误码词表）；界面分册 §5 的数据层加性扩展（timeFrom / agent / availability=unavailable、
主会话投影）也在本文件。解析器纯函数的拒绝矩阵在 `tests/test_assets_resolver.py`，范围登记在
`tests/test_assets_scope.py`。数据库一律是合成夹具，不读个人数据库。
"""
import ast
import base64
import hashlib
import hmac
import json
import os
import re
import struct
import sys
import unittest
import zlib
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.session_assets_case import (  # noqa: E402
    ALPHA_DIR, PROJECT_ALPHA, FixtureCase, file_part, load_modules)

MODULE = ROOT / "plugins" / "zcode-token-usage-statusbar" / "assets_query.py"
SID = "sess_11111111-1111-1111-1111-111111111111"
SID_OTHER = "sess_22222222-2222-2222-2222-222222222222"
AID = "tool-result-33333333-3333-3333-3333-333333333333"
URI = "zcode-artifact://%s/%s" % (SID, AID)
HOME = "/tmp/zu-assets-home"
DATA_DIR = HOME + "/data"
# 总纲 §8 的错误码全集，加上数据分册补充的 invalid_input：模块里写死的错误码不得越出这个集合
ERROR_CODES = frozenset((
    "scope_unbound", "scope_mismatch", "stale_generation", "denied", "remote_unsupported", "schema_unsupported",
    "artifact_missing", "local_missing", "changed", "unsupported_mime", "too_large", "busy", "timeout", "cancelled",
    "unavailable", "navigation_unsupported", "ambiguous_instance", "binding_unverified", "multi_window", "expired",
    "invalid_input"))
# 只读数据层里不该出现的属性调用。前一族名字独特，任何接收者都不许有；后一族与字符串方法重名
# （`"a".replace(...)` 很常见），只查接收者是 `os` 模块的调用。`write` 单独核对：只许写给应答流与 stderr。
SIDE_EFFECT_METHODS = frozenset((
    "write_text", "write_bytes", "unlink", "rmtree", "mkdir", "makedirs", "executescript", "executemany", "connect",
    "system", "popen", "write"))
OS_MUTATING_METHODS = frozenset((
    "remove", "rename", "replace", "utime", "chmod", "chown", "symlink", "link", "truncate", "removedirs", "renameat"))
# 解析器内部函数抛的是解析器状态词表（available / missing / unsupported / unavailable / denied，分册 §10），
# 由内容层与定位符换成协议错误码；除这两个函数外，写死的错误码只能出自总纲
RESOLVER_FUNCTIONS = frozenset(("open_regular_file", "_assert_within_root"))
# 返回内容读取失败态的函数：它们的 `state` 只能用总纲的错误码
CONTENT_FUNCTIONS = frozenset((
    "content", "_read_artifact", "_read_inline", "_read_reference", "_content_outcome", "_text_outcome",
    "_embedded_text_outcome", "_declared_outcome"))


def png_bytes(width, height, raw=b""):
    """只有文件头需要真实：尺寸解析只读 IHDR，IDAT 用存储块（不压缩）让体积随 `raw` 线性增长。"""
    def chunk(kind, payload):
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload) & 0xffffffff)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 0))
            + chunk(b"IEND", b""))


def data_url(mime, payload):
    return "data:%s;base64,%s" % (mime, base64.b64encode(payload).decode("ascii"))


def one(items, predicate, what):
    matches = [item for item in items if predicate(item)]
    if len(matches) != 1:
        raise AssertionError("%s：期望恰好 1 个，实际 %d 个（%s）" % (what, len(matches), matches))
    return matches[0]


def ids(items):
    return [item["assetId"] for item in items]


def enclosing_function(owners, node):
    while node in owners:
        node = owners[node]
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            return node
    return None


class ClassificationTests(unittest.TestCase):
    """`classify_file_part` 的归类矩阵（数据分册 §5.4、§5.7）。纯函数，不建库。"""

    @classmethod
    def setUpClass(cls):
        cls.aq, _fixture = load_modules("classify")

    def classify(self, part, **kwargs):
        args = dict(part_id="part_abc", origin_session_id=SID, home=HOME, env={})
        args.update(kwargs)
        return self.aq.classify_file_part(part, **args)

    def test_pasted_artifact_is_a_snapshot_in_the_default_collection(self):
        out = self.classify({"type": "file", "mime": "image/png", "url": URI,
                             "metadata": {"storageKind": "artifact", "artifactUri": URI}})
        self.assertIsNone(out["excluded"])
        self.assertEqual((out["collection"], out["source"], out["evidence"], out["integrity"]),
                         ("default", "paste", "captured", "snapshot"))
        self.assertEqual((out["storage"], out["availability"], out["reason"]), ("artifact", "available", None))
        self.assertEqual(out["entity_key"], "artifact:%s/%s" % (SID, AID))
        self.assertEqual(out["artifact"], (SID, AID))

    def test_uploaded_artifact_with_hash_merges_by_content_hash(self):
        digest = hashlib.sha256(b"upload bytes").hexdigest()
        bare = {"type": "file", "mime": "text/plain", "filename": "a.txt", "url": URI,
                "source": {"type": "file", "path": DATA_DIR + "/a.txt"},
                "metadata": {"storageKind": "artifact", "sha256": digest, "sizeBytes": 12}}
        out = self.classify(bare)
        self.assertEqual(out["source"], "upload")
        self.assertEqual(out["entity_key"], "sha256:" + digest)          # 裸十六进制统一成带前缀
        self.assertEqual((out["size"], out["declared_mime"]), (12, "text/plain"))
        prefixed = dict(bare, metadata={"storageKind": "artifact", "sha256": "sha256:" + digest})
        self.assertEqual(self.classify(prefixed)["entity_key"], out["entity_key"])

    def test_malformed_content_hash_does_not_merge_by_content(self):
        """`metadata.sha256` 形状不对（不是 64 位小写十六进制）就不按内容合并：实体键退回 artifact 身份——
            两个各带同样畸形哈希的不同 artifact 仍是两个资源，不因一句坏元数据并成一个。"""
        base = {"type": "file", "mime": "text/plain", "filename": "a.txt", "url": URI,
                "source": {"type": "file", "path": DATA_DIR + "/a.txt"}}
        for bad in ("not-a-hash", "sha256:", "sha256:abc", "sha256:" + "a" * 63, "z" * 64, "a" * 64 + ".tmp",
                    "a" * 64 + "\n", "", 42):
            with self.subTest(sha256=bad):
                out = self.classify(dict(base, metadata={"storageKind": "artifact", "sha256": bad}))
                self.assertEqual(out["entity_key"], "artifact:%s/%s" % (SID, AID))

    def test_artifact_combos_without_both_filename_and_source_are_unknown_source(self):
        base = {"type": "file", "mime": "image/png", "url": URI, "metadata": {"storageKind": "artifact"}}
        for extra in ({"filename": "named.png"}, {"source": {"type": "file", "path": DATA_DIR + "/x.png"}}):
            with self.subTest(extra=sorted(extra)):
                out = self.classify(dict(base, **extra))
                self.assertEqual((out["collection"], out["source"], out["evidence"]), ("default", "unknown", "captured"))
        self.assertIsNone(self.classify(dict(base, source={"type": "file", "path": DATA_DIR + "/x.png"}))["raw_name"])

    def test_artifact_with_unparseable_uri_is_unsupported_and_keyed_by_part(self):
        for uri in ("zcode-artifact://sess_x/not-an-id", "zcode-artifact://sess_x", "https://evil.example/x",
                    "zcode-artifact://sess_x/../../etc", None, 42):
            with self.subTest(uri=uri):
                out = self.classify({"type": "file", "mime": "image/png", "url": uri,
                                     "metadata": {"storageKind": "artifact"}})
                self.assertEqual((out["availability"], out["reason"]), ("unsupported", "invalid_uri"))
                self.assertEqual((out["entity_key"], out["artifact"], out["collection"]),
                                 ("part:part_abc", None, "default"))

    def test_artifact_session_binding(self):
        part = {"type": "file", "mime": "image/png", "url": URI, "metadata": {"storageKind": "artifact"}}
        self.assertIsNone(self.classify(part)["reason"])
        self.assertEqual(self.classify(part, origin_session_id=SID_OTHER)["reason"], "session_mismatch")
        self.assertEqual(self.classify(part, origin_session_id=SID_OTHER)["availability"], "missing")
        self.assertIsNone(self.classify(part, origin_session_id=SID_OTHER, fork_origin_session_id=SID)["reason"])
        stranger = "sess_99999999-9999-9999-9999-999999999999"
        self.assertEqual(self.classify(part, origin_session_id=SID_OTHER, fork_origin_session_id=stranger)["reason"],
                         "session_mismatch")
        self.assertEqual(self.classify(part, is_authorized=lambda session: False)["reason"], "session_mismatch")
        self.assertIsNone(self.classify(part, is_authorized=lambda session: True)["reason"])

    def test_inline_data_url_facts(self):
        payload = b"\x89PNG\r\n\x1a\n" + b"x" * 30
        out = self.classify({"type": "file", "mime": "image/*", "url": data_url("image/png", payload),
                             "metadata": {"storageKind": "inline"}})
        self.assertEqual((out["collection"], out["source"], out["evidence"], out["integrity"], out["inline_kind"]),
                         ("default", "upload", "captured", "snapshot", "data"))
        self.assertEqual(out["entity_key"], "sha256:" + hashlib.sha256(payload).hexdigest())
        self.assertEqual((out["size"], out["declared_mime"], out["availability"]),
                         (len(payload), "image/png", "available"))       # 泛型声明以 data URL 头为准
        declared = {"type": "file", "mime": "image/png", "url": data_url("image/jpeg", payload),
                    "metadata": {"storageKind": "inline", "sizeBytes": 7}}
        self.assertEqual((self.classify(declared)["size"], self.classify(declared)["declared_mime"]), (7, "image/png"))

    def test_inline_data_url_failures(self):
        bad = {"type": "file", "mime": "image/png", "url": "data:image/png;base64,A@AA",
               "metadata": {"storageKind": "inline"}}
        self.assertEqual((self.classify(bad)["availability"], self.classify(bad)["reason"]),
                         ("unsupported", "invalid_data_url"))
        self.assertEqual(self.classify(dict(bad, url="data:image/png,plain-text"))["reason"], "invalid_data_url")
        too_big = {"type": "file", "mime": "image/png", "url": data_url("image/png", b"y" * 40),
                   "metadata": {"storageKind": "inline"}}
        with mock.patch.object(self.aq, "IMAGE_MAX_BYTES", 16):
            out = self.classify(too_big)
        self.assertEqual((out["availability"], out["reason"], out["entity_key"]),
                         ("unsupported", "too_large", "part:part_abc"))

    def test_inline_data_over_the_merge_limit_is_keyed_by_part(self):
        """内嵌附件解码后超过合并上限（data URL 与全文内嵌两种形态都是）：不再算内容哈希（扫描期不为大块正文
            做哈希），按 part 区分；上限以内的同内容照常按内容合并。"""
        part = {"type": "file", "mime": "image/png", "url": data_url("image/png", b"y" * 40),
                "metadata": {"storageKind": "inline"}}
        text_part = {"type": "file", "mime": "text/plain", "filename": "n.txt", "url": DATA_DIR + "/n.txt",
                     "metadata": {"storageKind": "inline", "preview": {"text": "n" * 40, "truncated": False}}}
        with mock.patch.object(self.aq, "INLINE_HASH_MAX_BYTES", 16):
            keys = {self.classify(part, part_id="part_%d" % number)["entity_key"] for number in range(2)}
            self.assertEqual(self.classify(text_part, part_id="part_9")["entity_key"], "part:part_9")
        self.assertEqual(keys, {"part:part_0", "part:part_1"})
        self.assertEqual(self.classify(part)["entity_key"], "sha256:" + hashlib.sha256(b"y" * 40).hexdigest())
        self.assertEqual(self.classify(text_part, part_id="part_9")["entity_key"],
                         "sha256:" + hashlib.sha256(("n" * 40).encode("utf-8")).hexdigest())

    def test_inline_empty_payload_is_a_zero_byte_asset(self):
        out = self.classify({"type": "file", "mime": "text/plain", "url": "data:text/plain;base64,",
                             "metadata": {"storageKind": "inline"}})
        self.assertEqual((out["availability"], out["reason"], out["size"]), ("available", None, 0))
        self.assertEqual(out["entity_key"], "sha256:" + hashlib.sha256(b"").hexdigest())

    def test_inline_full_text_attachment_is_a_snapshot(self):
        text = "first line\n第二行\n"
        out = self.classify({"type": "file", "mime": "text/plain", "filename": "note.txt", "url": "note.txt",
                             "metadata": {"storageKind": "inline", "preview": {"text": text, "truncated": False}}})
        self.assertEqual((out["collection"], out["source"], out["evidence"], out["integrity"], out["inline_kind"]),
                         ("default", "upload", "captured", "snapshot", "text"))
        self.assertEqual(out["entity_key"], "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest())
        self.assertEqual((out["size"], out["availability"]), (len(text.encode("utf-8")), "available"))
        missing = self.classify({"type": "file", "mime": "text/plain", "filename": "note.txt", "url": "note.txt",
                                 "metadata": {"storageKind": "inline", "preview": {"truncated": False}}})
        self.assertEqual((missing["availability"], missing["reason"], missing["entity_key"]),
                         ("missing", "no_content", "part:part_abc"))

    def test_file_references_go_to_the_references_collection(self):
        path = DATA_DIR + "/notes.txt"
        with_source = {"type": "file", "mime": "text/plain", "filename": "notes.txt", "url": path,
                       "metadata": {"storageKind": "inline", "preview": {"text": "x", "truncated": False}}}
        cases = (
            dict(with_source, source={"type": "file", "path": path}),
            dict(with_source, source={"type": "symbol", "path": path}, metadata={"storageKind": "inline",
                                                                                 "preview": {"text": "x", "truncated": True}}),
            dict(with_source, metadata={"storageKind": "inline", "preview": {"text": "x", "truncated": True}}),
            {"type": "file", "mime": "application/zip", "filename": "a.zip", "url": DATA_DIR + "/a.zip",
             "source": {"type": "file", "path": DATA_DIR + "/a.zip"},
             "metadata": {"storageKind": "local_ref", "recoverability": "metadata_only"}},
        )
        for part in cases:
            with self.subTest(storage=part["metadata"]["storageKind"], source="source" in part):
                out = self.classify(part)
                self.assertEqual((out["collection"], out["source"], out["evidence"], out["integrity"]),
                                 ("references", "reference", "reference", "mutable"))
                self.assertEqual((out["availability"], out["reason"]), ("unknown", None))
        key = self.classify(cases[0])["entity_key"]
        self.assertTrue(key.startswith("refpath:"))
        self.assertEqual(self.classify(cases[1])["entity_key"], key)        # 同路径不同 source.type 合并
        self.assertNotEqual(self.classify(cases[3])["entity_key"], key)
        self.assertNotEqual(self.classify(dict(cases[2], url="other.txt", filename="other.txt"))["entity_key"], key)

    def test_reference_path_policy_decides_availability(self):
        def reference(path):
            return self.classify({"type": "file", "mime": "text/plain", "filename": "x", "url": path,
                                  "source": {"type": "file", "path": path}, "metadata": {"storageKind": "local_ref"}})

        relative = reference("docs/x.txt")
        self.assertEqual((relative["availability"], relative["reason"]), ("unsupported", "relative_path"))
        self.assertEqual((reference("//server/share/x")["reason"], reference("\\\\?\\C:\\x")["reason"]),
                         ("unc_path", "device_path"))
        denied = reference(HOME + "/.zcode/cli/config.json")
        self.assertEqual((denied["availability"], denied["reason"]), ("denied", "deny_host_data"))
        self.assertEqual(reference(DATA_DIR + "/id_rsa")["reason"], "deny_sensitive_file")
        for out in (relative, denied):
            self.assertTrue(out["entity_key"].startswith("refpath:"))      # 实体键是哈希，不带路径明文
            self.assertNotIn(DATA_DIR, out["entity_key"])

    def test_relative_references_merge_only_within_one_session(self):
        """相对路径引用拿不到宿主当时的 cwd：只在同一会话内合并，跨会话的同名相对路径是不同实体。"""
        part = {"type": "file", "mime": "text/plain", "filename": "spec.md", "url": "docs/spec.md",
                "source": {"type": "file", "path": "docs/spec.md"},
                "metadata": {"storageKind": "inline", "preview": {"text": "x", "truncated": True}}}
        keys = {self.classify(part, part_id="part_%d" % number, origin_session_id=sid)["entity_key"]
                for number, sid in enumerate((SID, SID, SID_OTHER))}
        self.assertEqual(len(keys), 2, keys)

    def test_unresolvable_references_stay_separate_entities(self):
        """解析不出路径的引用（`url` 与 `source.path` 都不是字符串）没有可合并的依据：各算各的实体，不并成一个。"""
        keys = set()
        for number in range(2):
            out = self.classify({"type": "file", "mime": "application/octet-stream", "filename": "x.bin", "url": None,
                                 "metadata": {"storageKind": "local_ref"}}, part_id="part_%d" % number)
            self.assertEqual((out["collection"], out["availability"], out["reason"]),
                             ("references", "unsupported", "unresolvable_path"))
            keys.add(out["entity_key"])
        self.assertEqual(keys, {"part:part_0", "part:part_1"})

    def test_host_placeholders_keep_metadata_with_a_reason(self):
        path = DATA_DIR + "/broken.pdf"
        failed = self.classify({"type": "file", "mime": "application/pdf", "filename": "broken.pdf", "url": path,
                                "source": {"type": "file", "path": path},
                                "metadata": {"storageKind": "local_ref", "errorCode": "attachment_read_failed"}})
        self.assertEqual((failed["collection"], failed["source"], failed["evidence"], failed["integrity"],
                          failed["storage"], failed["availability"], failed["reason"]),
                         ("references", "unknown", "reference", "unknown", "local-ref", "missing", "read_failed"))
        self.assertEqual(failed["path"], path)
        invalid = self.classify({"type": "file", "mime": "application/pdf", "filename": "x.pdf", "url": path,
                                 "metadata": {"storageKind": "metadata_only", "errorCode": "attachment_pdf_invalid"}})
        self.assertEqual((invalid["storage"], invalid["availability"], invalid["reason"]),
                         ("unknown", "unsupported", "placeholder"))
        self.assertEqual(invalid["entity_key"], "part:part_abc")

    def test_placeholder_with_a_denied_path_is_denied(self):
        """占位的路径落在拒绝清单：denied 加清单原因，盖过「占位」自身的 unsupported——
            宿主数据与私钥不因为当初没读成就放行。"""
        for path, reason in ((HOME + "/.zcode/cli/config.json", "deny_host_data"),
                             (DATA_DIR + "/server.pem", "deny_sensitive_file"),
                             ("/dev/zero", "deny_device_dir")):
            with self.subTest(path=path):
                out = self.classify({"type": "file", "mime": "application/pdf", "filename": "x", "url": path,
                                     "source": {"type": "file", "path": path},
                                     "metadata": {"storageKind": "local_ref", "errorCode": "attachment_read_failed"}})
                self.assertEqual((out["collection"], out["availability"], out["reason"]), ("references", "denied", reason))

    def test_rows_that_cannot_be_placed_are_excluded_not_guessed(self):
        cases = (
            ("MCP 资源不是本地文件", {"type": "file", "mime": "text/plain", "url": "data:text/plain;base64,eA==",
                                    "source": {"type": "resource", "uri": "https://example.com/r"},
                                    "metadata": {"storageKind": "inline"}}, "resourceSource", "inline"),
            ("URL 附件", {"type": "file", "mime": "text/plain", "url": "https://example.com/a.txt",
                          "metadata": {"storageKind": "remote_ref"}}, "unsupportedStorage", "unknown"),
            ("只有元数据的占位", {"type": "file", "mime": "application/pdf", "url": DATA_DIR + "/x.pdf",
                               "metadata": {"storageKind": "metadata_only"}}, "unsupportedStorage", "unknown"),
            ("file: URL", {"type": "file", "mime": "image/png", "url": "file:///etc/passwd"}, "unsupportedStorage",
             "unknown"),
        )
        for label, part, excluded, storage in cases:
            with self.subTest(label=label):
                out = self.classify(part)
                self.assertEqual((out["excluded"], out["storage"], out["entity_key"]), (excluded, storage, None))

    def test_declared_metadata_is_normalized_and_only_trusted_when_well_formed(self):
        part = {"type": "file", "mime": "IMAGE/PNG; charset=binary", "url": URI,
                "metadata": {"storageKind": "artifact", "sizeBytes": True}}
        out = self.classify(part)
        self.assertEqual((out["declared_mime"], out["size"]), ("image/png", None))       # 布尔值不是字节数
        for size in (-1, "12", 12.5, 1 << 54):
            self.assertIsNone(self.classify(dict(part, metadata={"storageKind": "artifact", "sizeBytes": size}))["size"])
        self.assertIsNone(self.classify(dict(part, mime="not a mime"))["declared_mime"])


class _IndexCase(FixtureCase):
    """默认场景下把全部 alpha 会话登记为成员。"""

    TAG = "index"

    def setUp(self):
        super().setUp()
        self.alpha = tuple(name for name in self.fx.sessions if name.startswith("alpha"))
        self.ok(self.open(1, self.members(*self.alpha)))

    def reopen(self, generation, *names, **options):
        archived = options.get("archived", ())
        self.ok(self.open(generation, self.members(*(names or self.alpha), archived=archived)))

    def item_where(self, predicate, what, collection=None, generation=1):
        extra = {"filter": {"collection": collection}} if collection else {}
        return one(self.items(generation, **extra), predicate, what)

    def by_mime(self, mime, generation=1):
        return self.item_where(lambda item: item.get("mime") == mime, "mime " + mime, generation=generation)

    def reference(self, name, generation=1):
        item = self.item_where(lambda candidate: candidate["name"] == name, name + " 引用",
                               collection="references", generation=generation)
        refs = self.references(generation, item["assetId"])
        self.assertEqual(len(refs), 1, refs)
        return item, refs[0]

    def content(self, asset_id, mode, generation=1):
        return self.payload(self.ok(self.call("content", generation, assetId=asset_id, mode=mode)))

    def paste_without_size(self):
        fx = self.fx
        uri = fx.artifact("alpha-formats", "no-size", "prompt-no-size", self.fxm.tiny_png(2, 2))
        fx.message("alpha-formats", [("file", {"type": "file", "mime": "image/png", "url": uri,
                                               "metadata": {"storageKind": "artifact", "artifactUri": uri}})])
        return uri


class IndexProjectionTests(_IndexCase):
    def test_real_world_shapes_project_as_specified(self):
        # 名称: (type, storageKind, availability, source, evidenceKind)
        expect = {
            "report.md": ("document", "artifact", "available", "upload", "captured"),
            "shared.png": ("image", "artifact", "available", "upload", "captured"),
            "readme.md": ("document", "inline", "available", "upload", "captured"),       # 内嵌全文附件
            "small.txt": ("document", "inline", "available", "upload", "captured"),
            "pasted-note.txt": ("document", "inline", "available", "upload", "captured"),
            "diagram.png": ("image", "artifact", "available", "upload", "captured"),
            "legacy.png": ("image", "artifact", "available", "upload", "captured"),
            "workflow.png": ("image", "artifact", "available", "upload", "captured"),
            "unassigned.png": ("image", "artifact", "available", "upload", "captured"),
            "child.png": ("image", "artifact", "available", "upload", "captured"),
        }
        items = self.items(1)
        for name, wanted in expect.items():
            with self.subTest(name=name):
                item = one(items, lambda candidate: candidate["name"] == name, name)
                self.assertEqual((item["type"], item["storageKind"], item["availability"],
                                  item.get("availabilityReason"), item["integrity"]),
                                 (wanted[0], wanted[1], wanted[2], None, "snapshot"))
                self.assertEqual([(ref["source"], ref["evidenceKind"]) for ref in self.references(1, item["assetId"])],
                                 [(wanted[3], wanted[4])])
        notes = sorted((item["sizeBytes"], item["contentHash"]) for item in items if item["name"] == "notes.txt")
        self.assertEqual([size for size, _digest in notes], [14, 32])           # 同名不同哈希：两个实体
        self.assertNotEqual(notes[0][1], notes[1][1])
        self.assertTrue(all(digest.startswith("sha256:") and len(digest) == 71 for _size, digest in notes))
        fx = self.fx
        self.assertNotEqual(fx.uris["paste-a"], fx.uris["paste-b"])

    def test_file_references_are_mutable_and_listed_separately(self):
        references = self.items(1, filter={"collection": "references"})
        self.assertEqual({item["name"]: (item["type"], item["storageKind"], item["availability"], item["integrity"])
                          for item in references},
                         {"notes.txt": ("document", "inline", "unknown", "mutable"),
                          "big.py": ("code", "inline", "unknown", "mutable"),
                          "archive.zip": ("archive", "local-ref", "unknown", "mutable")})
        for item in references:
            self.assertEqual([(ref["source"], ref["evidenceKind"]) for ref in self.references(1, item["assetId"])],
                             [("reference", "reference")])

    def test_list_dimensions_come_from_metadata_only(self):
        """扫描不解码：列表里的尺寸只取 `metadata.image`；没有宽高的图片在列表里不带尺寸，读取元信息时才从文件头得。"""
        shared = self.by_name(1, "shared.png")                                 # 上传：宿主记了原始尺寸
        self.assertEqual((shared["dimensions"], shared["originalDimensions"], shared["resized"]),
                         ({"width": 5, "height": 5}, {"width": 5, "height": 5}, False))
        diagram = self.by_name(1, "diagram.png")
        self.assertNotIn("dimensions", diagram)
        self.assertEqual(self.content(diagram["assetId"], "metadata"),
                         {"state": "ok", "mode": "metadata", "mime": "image/png",
                          "sizeBytes": len(self.fxm.tiny_png(4, 4)), "width": 4, "height": 4})
        gif = self.by_mime("image/gif")
        self.assertEqual((gif["dimensions"], gif["source"]), ({"width": 3, "height": 7}, "paste"))
        resized = one(self.items(1), lambda item: item.get("resized") is True, "被宿主缩放过的粘贴图片")
        self.assertEqual((resized["dimensions"], resized["originalDimensions"]),
                         ({"width": 4, "height": 3}, {"width": 8, "height": 6}))

    def test_missing_artifact_keeps_its_row_with_a_reason(self):
        missing = one(self.items(1), lambda item: item["availability"] == "missing", "缺失的 artifact")
        self.assertEqual((missing["availabilityReason"], missing["hasContent"]), ("artifact_missing", False))
        self.assertTrue(missing["name"].startswith("image-"))

    def test_declared_image_with_other_bytes_is_available_but_not_previewable_as_image(self):
        broken = one(self.items(1), lambda item: item["type"] == "image" and item["sizeBytes"] == 19, "坏图")
        self.assertEqual((broken["availability"], broken["hasContent"]), ("available", True))
        self.assertEqual(self.content(broken["assetId"], "thumbnail"),
                         {"state": "unsupported_mime", "reason": "unknown_image_format", "mode": "thumbnail"})
        self.assertEqual(self.content(broken["assetId"], "text"),
                         {"state": "unsupported_mime", "reason": "not_text", "mode": "text"})
        self.assertEqual(self.content(broken["assetId"], "metadata")["mime"], "image/png")

    def test_ambiguous_entry_is_unsupported(self):
        if not self.fx.caps["hardlink"]:
            self.skipTest("此文件系统不支持硬链接：多命中一行缺席（该守卫在本平台零覆盖）")
        ambiguous = one(self.items(1), lambda item: item.get("availabilityReason") == "ambiguous_entry", "多命中")
        self.assertEqual((ambiguous["availability"], ambiguous["hasContent"]), ("unsupported", False))
        self.assertEqual(self.content(ambiguous["assetId"], "thumbnail")["reason"], "ambiguous_entry")

    def test_symlinked_entry_is_unsupported(self):
        if not self.fx.caps["symlink"]:
            self.skipTest("此平台不允许创建符号链接：链接条目一行缺席（该守卫在本平台零覆盖）")
        linked = one(self.items(1), lambda item: item.get("availabilityReason") == "not_regular_file", "链接条目")
        self.assertEqual((linked["availability"], linked["hasContent"]), ("unsupported", False))
        self.assertEqual(self.content(linked["assetId"], "thumbnail")["reason"], "not_regular_file")

    def test_entity_availability_is_the_best_copy(self):
        fx = self.fx
        fx.message("alpha-formats", [("file", file_part(fx.uris["paste-a"], "foreign.png"))])   # 会话绑定不成立
        fx._con.commit()
        self.reopen(2, "alpha-main", "alpha-formats")
        merged = one(self.items(2), lambda item: item["referenceCount"] == 2
                     and any(ref["availability"] == "missing" for ref in self.references(2, item["assetId"]))
                     and any(ref["availability"] == "available" for ref in self.references(2, item["assetId"])),
                     "一份可读、一份绑定不成立的实体")
        self.assertEqual((merged["availability"], merged.get("availabilityReason")), ("available", None))
        self.assertEqual(self.content(merged["assetId"], "thumbnail", 2)["state"], "ok")

    def test_entity_availability_is_the_best_copy_whichever_came_first(self):
        """「取引用里最好的一个」与扫描顺序无关：先扫到的引用是绑定不成立的那份，实体仍按可读的那份显示。"""
        fx = self.fx
        fx.message("alpha-formats", [("file", file_part(fx.uris["paste-a"], "foreign.png"))])   # 会话绑定不成立
        fx._con.commit()
        self.reopen(2, "alpha-formats", "alpha-main")                                  # 坏的那份先被扫到
        merged = one(self.items(2), lambda item: item["referenceCount"] == 2, "先扫到坏副本的实体")
        self.assertEqual({(ref["sessionId"] == fx.sessions["alpha-formats"], ref["availability"])
                          for ref in self.references(2, merged["assetId"])},
                         {(True, "missing"), (False, "available")})
        self.assertEqual((merged["availability"], merged.get("availabilityReason")), ("available", None))

    def test_only_file_parts_are_collected(self):
        """只收 `type = "file"` 的 part 行。SQL 预筛只是按子串 `"file"` 命中，命中但类型不是 file 的行
            （工具调用的参数里带 `"kind": "file"`、长得像 artifact 的工具结果）既不进集合，也不计入排除计数。"""
        fx = self.fx
        uri = fx.uris["paste-a"]

        def census():
            rows = [(item["name"], item["referenceCount"])
                    for collection in (None, "references")
                    for item in self.items(1, **({"filter": {"collection": collection}} if collection else {}))]
            return sorted(rows), self.ok(self.call("snapshot", 1))["diagnostics"]["excludedParts"]

        before = census()
        fx.raw_message("alpha-main", "user", json.dumps(
            {"type": "tool", "tool": "read", "state": {"input": {"kind": "file", "path": "/x"}}}))
        fx.raw_message("alpha-main", "user", json.dumps(
            {"type": "tool-result", "url": uri, "metadata": {"storageKind": "artifact", "artifactUri": uri},
             "state": {"kind": "file"}}))
        fx._con.commit()
        self.reopen(1)
        self.assertEqual(census(), before)

    def test_dedup_uses_content_hash_or_artifact_identity(self):
        fx = self.fx
        payload = self.fxm.tiny_png(11, 10)
        fx.upload("alpha-main", "dedup-one", "one.png", payload, mime="image/png")
        fx.upload("alpha-formats", "dedup-two", "two.png", payload, mime="image/png")
        fx._con.commit()
        self.reopen(2, "alpha-main", "alpha-formats")
        merged = one(self.items(2), lambda item: item["name"] in ("one.png", "two.png"), "同内容两次上传")
        self.assertEqual((merged["name"], merged["referenceCount"]), ("two.png", 2))       # 名称取最新引用
        self.assertEqual(merged["contentHash"], "sha256:" + hashlib.sha256(payload).hexdigest())
        self.assertEqual(sorted(ref["sessionTitle"] for ref in self.references(2, merged["assetId"])),
                         ["T alpha-formats", "T alpha-main"])
        pasted = [item for item in self.items(2) if item["storageKind"] == "artifact" and item["source"] == "paste"
                  and item["sizeBytes"] == 74 and not item.get("resized")]
        self.assertEqual(sorted(item["referenceCount"] for item in pasted), [1, 1])         # 无哈希的粘贴按 artifact 身份区分

    def test_projections_carry_no_paths(self):
        forbidden = (str(self.fx.home), "zcode-artifact://", "/synthetic/home/projects", str(self.fx.work), "tool-result-")
        dumped = [self.call("snapshot", 1), self.call("sessions", 1), self.call("list", 1),
                  self.call("list", 1, filter={"collection": "references"})]
        for item in self.items(1) + self.items(1, filter={"collection": "references"}):
            dumped += [self.call("detail", 1, assetId=item["assetId"]),
                       self.call("references", 1, assetId=item["assetId"]),
                       self.call("content", 1, assetId=item["assetId"], mode="metadata")]
        text = json.dumps(dumped)
        for needle in forbidden:
            with self.subTest(needle=needle):
                self.assertNotIn(needle, text)

    def test_size_is_omitted_when_unknown(self):
        self.paste_without_size()
        self.fx._con.commit()
        self.reopen(2, "alpha-formats")
        item = one(self.items(2), lambda candidate: candidate["name"].startswith("image-") and "sizeBytes" not in candidate,
                   "没有声明字节数的资源")
        self.assertEqual((item["availability"], item.get("sizeBytes")), ("available", None))
        self.assertEqual(self.content(item["assetId"], "metadata", 2)["sizeBytes"], len(self.fxm.tiny_png(2, 2)))

    def test_counts_add_up_and_filtered_count_is_separate(self):
        page = self.ok(self.call("list", 1))
        counts = page["counts"]
        for facet in ("byType", "bySource", "byAvailability"):
            self.assertEqual(sum(counts[facet].values()), counts["assets"], facet)
        self.assertEqual(counts["referenceRows"], sum(item["referenceCount"] for item in page["items"]))
        snapshot_counts = self.ok(self.call("snapshot", 1))["counts"]
        self.assertEqual({name: value for name, value in snapshot_counts.items() if name != "references"}, counts)
        self.assertEqual(snapshot_counts["references"], len(self.items(1, filter={"collection": "references"})))
        self.assertEqual((page["filteredCount"], page["complete"]), (counts["assets"], True))
        filtered = self.ok(self.call("list", 1, filter={"type": "image"}))
        self.assertEqual((filtered["filteredCount"], filtered["counts"]["assets"]),
                         (counts["byType"]["image"], counts["assets"]))
        nothing = self.ok(self.call("list", 1, filter={"query": "no-such-name"}))
        self.assertEqual((nothing["items"], nothing["filteredCount"], nothing["nextCursor"]), ([], 0, None))
        self.assertEqual(nothing["counts"], counts)                       # 全范围计数不随筛选变


class ListAndCursorTests(_IndexCase):
    def all_pages(self, generation=1, **extra):
        seen, cursor = [], None
        for _page_number in range(50):                  # 有界：游标实现出错时报错，不死循环
            page = self.ok(self.call("list", generation, cursor=cursor, **extra))
            seen += page["items"]
            cursor = page["nextCursor"]
            if cursor is None:
                return seen
        self.fail("list 翻了 50 页仍有 nextCursor")

    def test_filters(self):
        everything = self.items(1)
        image = self.ok(self.call("list", 1, filter={"type": "image"}))["items"]
        self.assertEqual({item["type"] for item in image}, {"image"})
        self.assertEqual(len(image), sum(1 for item in everything if item["type"] == "image"))
        self.assertEqual({item["storageKind"] for item in self.ok(self.call("list", 1, filter={"storage": "inline"}))["items"]},
                         {"inline"})
        self.assertEqual({item["availability"] for item in
                          self.ok(self.call("list", 1, filter={"availability": "missing"}))["items"]}, {"missing"})
        self.assertEqual({ref["source"] for item in self.ok(self.call("list", 1, filter={"source": "paste"}))["items"]
                          for ref in self.references(1, item["assetId"])}, {"paste"})
        # 按会话筛选：实体的引用里只要有一条属于该会话就命中
        main = self.fx.sessions["alpha-main"]
        page = self.ok(self.call("list", 1, filter={"session": main}))
        self.assertEqual(page["filteredCount"], len(page["items"]))
        self.assertGreater(len(page["items"]), 5)
        for item in page["items"]:
            self.assertIn(main, [ref["sessionId"] for ref in self.references(1, item["assetId"])])
        self.assertEqual(self.ok(self.call("list", 1, filter={"session": self.fx.sessions["alpha-no-usage"]}))["items"], [])
        # 名称子串匹配，大小写不敏感
        self.assertEqual([item["name"] for item in self.ok(self.call("list", 1, filter={"query": "REPORT"}))["items"]],
                         ["report.md"])
        self.assertEqual(len(self.ok(self.call("list", 1, filter={"query": ".PNG"}))["items"]),
                         sum(1 for item in everything if ".png" in item["name"]))
        self.assertEqual(self.ok(self.call("list", 1, filter={"collection": "references", "type": "code"}))["filteredCount"], 1)

    def test_archived_filter(self):
        self.reopen(2, archived=("alpha-legacy-id",))
        legacy = self.by_name(2, "legacy.png")
        self.assertIn("legacy.png", sorted(item["name"] for item in self.items(2)))
        without = [item["name"] for item in self.ok(self.call("list", 2, filter={"archived": "exclude"}))["items"]]
        self.assertNotIn("legacy.png", without)
        self.assertGreater(len(without), 5)
        only = self.ok(self.call("list", 2, filter={"archived": "only"}))
        self.assertEqual([item["assetId"] for item in only["items"]], [legacy["assetId"]])
        self.assertEqual(only["filteredCount"], 1)

    def test_filter_values_are_enumerated(self):
        bad = ({"type": "photo"}, {"source": "tool"}, {"storage": "local_ref"}, {"availability": "gone"},
               {"archived": "true"}, {"collection": "all"}, {"query": 5}, {"query": "x" * 201}, {"session": "../x"},
               {"session": "sess_not-a-member"}, {"limit": 5}, "image")
        for flt in bad:
            with self.subTest(filter=flt):
                self.assertError(self.call("list", 1, filter=flt), "invalid_input")

    def test_sorts_define_a_total_order(self):
        self.paste_without_size()                          # 一个没有字节数的资源：size 排序里排最后
        self.fx._con.commit()
        self.reopen(2, "alpha-formats", "alpha-main", "alpha-workflow")
        items = self.items(2)
        self.assertGreaterEqual(sum(1 for item in items if "sizeBytes" not in item), 1)
        for sort, key in (
                ("recent", lambda item: (-item["lastSeenAt"], item["assetId"])),
                ("name", lambda item: (item["name"].casefold(), item["name"], item["assetId"])),
                ("size", lambda item: ((0, -item["sizeBytes"]) if "sizeBytes" in item else (1, 0), item["assetId"])),
                ("type", lambda item: (item["type"], item["name"].casefold(), item["assetId"]))):
            with self.subTest(sort=sort):
                self.assertEqual(ids(self.ok(self.call("list", 2, sort=sort))["items"]), ids(sorted(items, key=key)))
        self.assertEqual(ids(self.ok(self.call("list", 2))["items"]), ids(items))          # 缺省最近优先
        by_size = self.ok(self.call("list", 2, sort="size"))["items"]
        unknown = [index for index, item in enumerate(by_size) if "sizeBytes" not in item]
        self.assertEqual(unknown, list(range(len(by_size) - len(unknown), len(by_size))))
        for sort in ("name ", "NAME", 5, ["name"]):
            with self.subTest(sort=sort):
                self.assertError(self.call("list", 2, sort=sort), "invalid_input", "bad_sort")

    def test_keyset_pages_have_no_duplicates_or_gaps(self):
        for sort in ("recent", "name", "size", "type"):
            whole = self.ok(self.call("list", 1, sort=sort))["items"]
            for limit in (1, 3, 7, 60):
                with self.subTest(sort=sort, limit=limit):
                    self.assertEqual(ids(self.all_pages(1, sort=sort, limit=limit)), ids(whole))

    def test_limit_bounds(self):
        self.assertEqual(len(self.ok(self.call("list", 1, limit=1))["items"]), 1)
        self.assertEqual(len(self.ok(self.call("list", 1, limit=60))["items"]), min(60, self.ok(self.call("list", 1))["filteredCount"]))
        for limit in (0, 61, -1, True, "5", 2.5):
            with self.subTest(limit=limit):
                self.assertError(self.call("list", 1, limit=limit), "invalid_input", "bad_limit")

    def test_cursor_is_signed_and_bound(self):
        cursor = self.ok(self.call("list", 1, limit=3, sort="name"))["nextCursor"]
        self.assertIsNotNone(cursor)
        body, _sep, signature = cursor.partition(".")
        self.assertGreater(len(signature), 16)
        flipped = body[:-1] + ("A" if body[-1] != "A" else "B")
        for tampered in (flipped + "." + signature, body + "." + signature[::-1], body, cursor + "A", "A" + cursor):
            with self.subTest(cursor=tampered[:24]):
                self.assertError(self.call("list", 1, sort="name", cursor=tampered), "invalid_input", "bad_cursor")
        for bad in ("", "garbage", "a.b", 5, [], {}, "x" * 5000):
            with self.subTest(cursor=bad):
                self.assertError(self.call("list", 1, sort="name", cursor=bad), "invalid_input", "bad_cursor")
        self.assertError(self.call("list", 1, sort="name", cursor=cursor, filter={"type": "image"}),
                         "invalid_input", "cursor_mismatch")
        self.assertError(self.call("list", 1, sort="recent", cursor=cursor), "invalid_input", "cursor_mismatch")
        self.assertError(self.call("list", 2, sort="name", cursor=cursor), "stale_generation", "generation_mismatch")
        self.reopen(2)
        self.assertError(self.call("list", 2, sort="name", cursor=cursor), "invalid_input", "cursor_mismatch")
        sessions_cursor = self.ok(self.call("sessions", 2, limit=2))["nextCursor"]
        self.assertIsNotNone(sessions_cursor)
        self.assertError(self.call("list", 2, cursor=sessions_cursor), "invalid_input", "cursor_mismatch")
        self.assertError(self.call("sessions", 2, cursor=cursor), "invalid_input", "cursor_mismatch")
        # 游标里不带实体键、不带路径：只有版本、代际、筛选哈希、排序与全序位置
        decoded = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)).decode("ascii"))
        self.assertEqual(sorted(decoded), ["f", "g", "k", "s", "v"])
        self.assertNotIn("sha256", cursor)

    def test_bad_cursors_never_reach_the_json_parser(self):
        """签名不对、不是 32 位小写十六进制、带非 ASCII 字符、超长、载荷深嵌套：一律 invalid_input / bad_cursor，
            不是内部错误（签名先验，没有有效签名的游标不进 JSON 解析器）。"""
        page = self.ok(self.call("list", 1, limit=1))
        body, _separator, signature = page["nextCursor"].partition(".")
        deep = base64.urlsafe_b64encode(b"[" * 20000).decode("ascii").rstrip("=")
        for cursor in (body + "." + signature[:-1], body + "." + signature.upper(), body + ".\u00e9",
                       body + ".." + signature, body + "." + "0" * 32, deep + "." + signature, "x" * 4097,
                       "x" * 5000 + "." + signature, body + "." + signature + ".x", body + "." + signature + "\n"):
            with self.subTest(cursor=cursor[:20]):
                self.assertError(self.call("list", 1, cursor=cursor), "invalid_input", "bad_cursor")
        with mock.patch.object(self.aq.json, "loads", wraps=self.aq.json.loads) as spy:
            # 载荷本身合法、只有签名不对：必须在解析之前就拒掉（长度超限的那条在长度检查就拒了，证明不了这一点）
            self.assertError(self.call("list", 1, cursor=body + "." + "0" * 32), "invalid_input", "bad_cursor")
        self.assertEqual(spy.call_count, 0, "签名不对的游标不该被解析")
        # 用本进程密钥签发的深嵌套载荷（长度在游标上限内）：解析不出来同样回 bad_cursor，不是内部错误
        body = base64.urlsafe_b64encode(b"[" * 3000).decode("ascii").rstrip("=")
        signed = hmac.new(self.worker._key, body.encode("ascii"), hashlib.sha256).hexdigest()[:32]
        self.assertLessEqual(len(body) + 33, 4096)
        self.assertError(self.call("list", 1, cursor=body + "." + signed), "invalid_input", "bad_cursor")

    def test_sessions_and_references_pages(self):
        sessions, cursor = [], None
        for _page_number in range(50):
            page = self.ok(self.call("sessions", 1, limit=2, cursor=cursor))
            sessions += page["items"]
            cursor = page["nextCursor"]
            if cursor is None:
                break
        else:
            self.fail("sessions 翻了 50 页仍有 nextCursor")
        self.assertEqual([s["sessionId"] for s in sessions], [m["sessionId"] for m in self.members(*self.alpha)])
        self.assertEqual(len({s["sessionId"] for s in sessions}), len(sessions))
        asset = one(self.items(1), lambda item: item["referenceCount"] == 2, "alpha-main 的粘贴图片（fork 继承了一份）")
        refs, cursor = [], None
        for _page_number in range(50):
            page = self.ok(self.call("references", 1, assetId=asset["assetId"], limit=1, cursor=cursor))
            refs += page["items"]
            cursor = page["nextCursor"]
            if cursor is None:
                break
        else:
            self.fail("references 翻了 50 页仍有 nextCursor")
        self.assertEqual([ref.get("inherited") for ref in refs], [True, None])            # 新的在前（fork 的继承消息更晚）
        first_cursor = self.ok(self.call("references", 1, assetId=asset["assetId"], limit=1))["nextCursor"]
        other = self.by_name(1, "report.md")["assetId"]
        self.assertError(self.call("references", 1, assetId=other, cursor=first_cursor), "invalid_input", "cursor_mismatch")
        self.assertError(self.call("references", 2, assetId=asset["assetId"], cursor=first_cursor),
                         "stale_generation", "generation_mismatch")

    def test_cursor_survives_index_growth(self):
        fx = self.fx
        # 片预算 0 = 每片恰好扫一个成员（advance 在每个成员扫完后判 now >= now + 预算，恒成立）。原先写 0.05 毫秒，
        # 在 Windows 上切不出片：time.monotonic 是 GetTickCount64，约 15.6 毫秒才走一格，同一刻度里到不了截止时刻
        self.worker = self.aq.Worker(db_path=lambda: self.db_path, artifact_root=str(fx.artifacts_dir),
                                     home=str(fx.home), env={}, open_slice_ms=0, slice_ms=0)
        self.reopen(2, "alpha-main", "alpha-formats", "alpha-workflow")
        page = self.ok(self.call("list", 2, sort="name", limit=3))
        self.assertFalse(page["complete"])
        self.assertEqual(len(page["items"]), 3)
        head, cursor = page["items"], page["nextCursor"]
        for _attempt in range(50):                        # 推进到扫描结束（期间索引在增长）
            if self.ok(self.call("snapshot", 2))["progress"]["state"] == "complete":
                break
        whole = self.ok(self.call("list", 2, sort="name"))["items"]
        self.assertGreater(len(whole), len(head))
        rest = self.ok(self.call("list", 2, sort="name", cursor=cursor, limit=60))["items"]
        position = ids(whole).index(head[-1]["assetId"])
        self.assertEqual(ids(rest), ids(whole[position + 1:]))            # 位置之后的内容继续可读，无重复无遗漏

    def test_sessions_cursor_is_bound_to_the_member_list(self):
        """同代际刷新可能增删成员：成员清单变了，旧的 sessions 游标即 cursor_mismatch（页面从头重取），不让偏移量
        在变化的清单上静默跳项；清单没变时照常续页。"""
        first_index = self.worker.index
        cursor = self.ok(self.call("sessions", 1, limit=3))["nextCursor"]
        self.assertIsNotNone(cursor)
        self.reopen(1)                                                     # 清单没变：续页
        second = self.ok(self.call("sessions", 1, limit=3, cursor=cursor))
        self.assertEqual(len(second["items"]), 3)
        self.ok(self.open(1, self.members(*self.alpha[1:])))               # 清单少了一个成员
        self.assertError(self.call("sessions", 1, limit=3, cursor=cursor), "invalid_input", "cursor_mismatch")
        # 游标里只有版本、代际、成员清单的指纹与偏移：不带标题、不带会话 id
        body, _sep, _signature = cursor.partition(".")
        decoded = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)).decode("ascii"))
        self.assertEqual(sorted(decoded), ["g", "i", "m", "v"])
        self.assertEqual(decoded["m"], first_index.members_fingerprint)
        self.assertNotEqual(decoded["m"], self.worker.index.members_fingerprint)

    def test_references_cursor_survives_a_refresh_that_adds_references(self):
        """引用页的游标是 keyset（与 list 同款）：刷新后多出一条更新的引用，旧游标继续翻只得到原位置之后的项，
        不重复、不跳过；新的那条排在最前，等页面从头重取才出现。"""
        fx = self.fx
        payload = b"same bytes, uploaded again"
        for label in ("page-a", "page-b", "page-c"):
            fx.upload("alpha-main", label, "paged.md", payload)
        fx._con.commit()
        self.reopen(1)
        asset = one(self.items(1), lambda item: item["name"] == "paged.md", "分页用的上传")
        first = self.ok(self.call("references", 1, assetId=asset["assetId"], limit=1))
        cursor = first["nextCursor"]
        self.assertIsNotNone(cursor)
        fx.upload("alpha-main", "page-d", "paged.md", payload)
        fx._con.commit()
        self.reopen(1)                                                     # 同代际刷新
        self.assertEqual(self.by_name(1, "paged.md")["referenceCount"], 4)
        seen = [first["items"][0]["refId"]]
        for _page_number in range(10):
            if cursor is None:
                break
            page = self.ok(self.call("references", 1, assetId=asset["assetId"], limit=1, cursor=cursor))
            seen.append(page["items"][0]["refId"])
            cursor = page["nextCursor"]
        else:
            self.fail("references 翻了 10 页仍有 nextCursor")
        every = self.references(1, asset["assetId"])
        self.assertEqual(seen, [ref["refId"] for ref in every[1:]])
        self.assertEqual(len(set(seen)), 3)
        body, _sep, _signature = first["nextCursor"].partition(".")
        decoded = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)).decode("ascii"))
        self.assertEqual(sorted(decoded), ["a", "g", "k", "v"])          # 不带偏移量

    def test_sort_cache_is_bounded(self):
        """搜索框每敲一个字就是一个新筛选：排序缓存只留最近几份，不随筛选次数无界增长；被逐出的筛选重新排序。"""
        index = self.worker.index
        first_query, last_query = {"query": "x"}, {"query": "x" * 30}
        matching = self.ok(self.call("list", 1, filter=first_query))["filteredCount"]
        for length in range(1, 31):
            self.ok(self.call("list", 1, filter={"query": "x" * length}))
        self.assertEqual(len(index._sort_cache), self.aq._SORT_CACHE_MAX)
        with mock.patch.object(index, "_sort_key", wraps=index._sort_key) as spy:
            self.ok(self.call("list", 1, filter=last_query))
            self.assertEqual(spy.call_count, 0)                          # 最近的一份还在缓存里
            self.ok(self.call("list", 1, filter=first_query))
            self.assertEqual(spy.call_count, matching)                   # 最早的那份已被逐出：命中筛选的实体重新排序

    def test_sort_cache_is_dropped_when_a_later_slice_adds_entities(self):
        """排序缓存绑定修订号：扫描没跑完时查过的筛选，后面几片又扫出实体之后再查必须反映新实体，
            不能回早先那份（不全的）列表。每片只扫一个成员（片预算压到 0，理由见 test_cursor_survives_index_growth）。"""
        fx = self.fx
        self.worker = self.aq.Worker(db_path=lambda: self.db_path, artifact_root=str(fx.artifacts_dir),
                                     home=str(fx.home), env={}, open_slice_ms=0, slice_ms=0)
        self.reopen(2, "alpha-main", "alpha-formats", "alpha-workflow")
        partial = self.ok(self.call("list", 2, sort="name"))
        for _attempt in range(50):                        # 推进到扫描结束（期间索引在增长）
            if self.ok(self.call("snapshot", 2))["progress"]["state"] == "complete":
                break
        else:
            self.fail("扫描推进了 50 片仍未完成")
        whole = self.ok(self.call("list", 2, sort="name"))["items"]
        self.assertGreater(len(whole), len(partial["items"]))
        self.assertTrue({item["assetId"] for item in partial["items"]} < {item["assetId"] for item in whole})

    def test_ids_are_opaque_and_stable_within_a_generation(self):
        before = {item["name"]: item["assetId"] for item in self.items(1)}
        ref_ids = [ref["refId"] for item in self.items(1) for ref in self.references(1, item["assetId"])]
        self.assertTrue(all(re.match(r"^a[0-9a-f]{32}$", asset_id) for asset_id in before.values()))
        self.assertTrue(ref_ids and all(re.match(r"^r[0-9a-f]{32}$", ref_id) for ref_id in ref_ids))
        self.assertEqual(len(set(ref_ids)), len(ref_ids))
        self.reopen(1)                                                         # 同代际刷新：ID 不变
        after = {item["name"]: item["assetId"] for item in self.items(1)}
        self.assertEqual({name: after[name] for name in before}, before)
        other = self.aq.Worker(db_path=lambda: self.fx.db_path, artifact_root=str(self.fx.artifacts_dir),
                               home=str(self.fx.home), env={})
        response = other.handle({"id": 1, "op": "open_scope", "generation": 1, "scope": dict(PROJECT_ALPHA),
                                 "sessions": self.members(*self.alpha)})
        self.assertTrue(response["ok"], response)
        foreign = {item["name"]: item["assetId"] for item in other.handle({"id": 2, "op": "list", "generation": 1})["items"]}
        self.assertEqual(set(foreign), set(before))
        self.assertTrue(all(foreign[name] != before[name] for name in before))     # 进程密钥不同：跨进程不可复现


class P3FilterTests(_IndexCase):
    """界面分册 §5 的加性筛选（数据分册 §5.9）：时间下限、仅 Agent 产出、不可用归并，与新键的游标绑定。"""

    def test_time_from_filters_by_last_seen(self):
        """timeFrom 是「实体最近一次被引用的时间」的下限：恰好相等算命中，更早的落选；全范围计数不随筛选变。"""
        fx = self.fx
        everything = self.items(1)
        multi = one(everything, lambda item: {ref["sessionId"] for ref in self.references(1, item["assetId"])}
                    == {fx.sessions["alpha-main"], fx.sessions["alpha-fork"]}, "跨会话实体")
        self.assertEqual(multi["lastSeenAt"],
                         max(ref["time"] for ref in self.references(1, multi["assetId"])))   # 取最近一次引用
        latest = max(item["lastSeenAt"] for item in everything)
        at_zero = self.ok(self.call("list", 1, filter={"timeFrom": 0}))
        self.assertEqual((at_zero["filteredCount"], at_zero["counts"]["assets"]), (len(everything), len(everything)))
        newest = one(everything, lambda item: item["lastSeenAt"] == latest, "最新实体")
        at_latest = self.ok(self.call("list", 1, filter={"timeFrom": latest}))
        self.assertEqual(at_latest["filteredCount"],
                         sum(1 for item in everything if item["lastSeenAt"] == latest))   # 恰好等于：命中的是它
        self.assertIn(newest["assetId"], ids(at_latest["items"]))
        after = self.ok(self.call("list", 1, filter={"timeFrom": latest + 1}))
        self.assertEqual((after["items"], after["filteredCount"], after["nextCursor"]), ([], 0, None))
        item = self.by_name(1, "report.md")
        self.assertIn(item["assetId"], ids(self.items(1, filter={"timeFrom": item["lastSeenAt"]})))
        self.assertNotIn(item["assetId"], ids(self.items(1, filter={"timeFrom": item["lastSeenAt"] + 1})))

    def test_time_from_rejects_malformed_values(self):
        everything = self.items(1)
        self.assertEqual(len(self.items(1, filter={"timeFrom": None})), len(everything))    # 缺省：不过滤
        for bad in (-1, -1790000000000, 1.5, 1790000000000.0, "1790000000000", True, False, [0], {"t": 0}):
            with self.subTest(timeFrom=bad):
                self.assertError(self.call("list", 1, filter={"timeFrom": bad}), "invalid_input")

    def test_agent_only_matches_entities_with_an_agent_role_reference(self):
        """仅 Agent 产出：实体的任一引用带 agentRole 即命中（聚合的子代理引用记在根成员名下并带 subagent）。"""
        fx = self.fx
        payload = self.fxm.tiny_png(6, 5)
        fx.upload("alpha-main", "mixed-main", "mixed.png", payload, mime="image/png")
        fx.upload("alpha-child", "mixed-child", "child-mixed.png", payload, mime="image/png")
        fx._con.commit()
        self.reopen(2, "alpha-main")                       # alpha-child 不在成员清单里：经父链聚合才有 agentRole
        everything = self.items(2)
        self.assertTrue(everything)
        only = self.ok(self.call("list", 2, filter={"agent": "only"}))
        self.assertEqual({item["name"] for item in only["items"]}, {"child.png", "child-mixed.png"})
        for item in only["items"]:
            self.assertIn("subagent", [ref.get("agentRole") for ref in self.references(2, item["assetId"])])
        mixed = one(only["items"], lambda item: item["name"] == "child-mixed.png", "两份同内容上传合成的实体")
        self.assertEqual(mixed["referenceCount"], 2)       # 一份引用不带 agentRole 也不影响命中：任一引用满足
        self.assertEqual((only["filteredCount"], only["counts"]["assets"]), (2, len(everything)))
        self.assertEqual(ids(self.ok(self.call("list", 2, filter={"agent": "any"}))["items"]), ids(everything))
        self.assertEqual(ids(self.items(2)), ids(everything))          # 缺省（不传 agent）与 any 等价：不过滤

    def test_agent_filter_values_are_enumerated(self):
        for bad in ("all", "ONLY", "", 1, True, ["only"]):
            with self.subTest(agent=bad):
                self.assertError(self.call("list", 1, filter={"agent": bad}), "invalid_input")
        self.assertEqual(len(self.items(1, filter={"agent": None})), len(self.items(1)))    # null 同缺省

    def test_availability_unavailable_means_known_bad_and_excludes_unknown(self):
        # 「不可用」= 已知不可用（缺失 / 无权限 / 已变动 / 不支持）。`unknown` 是文件引用核对前的常态（§5.7、§8：核对后没变
        # 也回到 unknown），不算不可用——算进去等于把全部引用显示成不可用（2026-12-06 真机取证）
        known_bad = set(self.aq._UNAVAILABLE_SET)
        self.assertEqual(known_bad, {"missing", "denied", "changed", "unsupported"})
        self.assertNotIn("unknown", known_bad)
        self.assertNotIn("available", known_bad)
        everything = self.items(1)
        available = self.ok(self.call("list", 1, filter={"availability": "available"}))
        unavailable = self.ok(self.call("list", 1, filter={"availability": "unavailable"}))
        unknown = self.ok(self.call("list", 1, filter={"availability": "unknown"}))
        self.assertTrue(all(item["availability"] == "available" for item in available["items"]))
        self.assertTrue(all(item["availability"] in known_bad for item in unavailable["items"]))
        self.assertTrue(all(item["availability"] == "unknown" for item in unknown["items"]))
        ids_of = lambda response: {item["assetId"] for item in response["items"]}
        self.assertFalse(ids_of(available) & ids_of(unavailable) or ids_of(available) & ids_of(unknown)
                         or ids_of(unavailable) & ids_of(unknown))                       # 两两互斥
        self.assertEqual(ids_of(available) | ids_of(unavailable) | ids_of(unknown), {item["assetId"] for item in everything})   # 合起来是全部
        self.assertEqual(available["filteredCount"] + unavailable["filteredCount"] + unknown["filteredCount"], len(everything))
        self.assertEqual({item["availability"] for item in unavailable["items"]},
                         {item["availability"] for item in everything} - {"available", "unknown"})
        # 引用集合：核对前恒为 unknown（不是不可用）；落在拒绝清单的才是不可用
        self.fx.mention("alpha-main", str(self.fx.home / ".ssh" / "id_rsa"), "-----BEGIN-----")
        self.fx._con.commit()
        self.reopen(2, "alpha-main")
        refs = self.items(2, filter={"collection": "references"})
        self.assertGreaterEqual(len(refs), 3)
        refs_unavailable = self.ok(self.call("list", 2, filter={"collection": "references",
                                                                "availability": "unavailable"}))
        refs_unknown = self.ok(self.call("list", 2, filter={"collection": "references",
                                                            "availability": "unknown"}))
        self.assertEqual({item["availability"] for item in refs_unavailable["items"]}, {"denied"})
        self.assertEqual({item["availability"] for item in refs_unknown["items"]}, {"unknown"})
        self.assertEqual(refs_unavailable["filteredCount"] + refs_unknown["filteredCount"], len(refs))
        self.assertLess(refs_unavailable["filteredCount"], len(refs), "核对前的引用不算不可用")
        self.assertEqual(len(self.items(2, filter={"collection": "references", "availability": "available"})), 0)
        # 词表完整性：unavailable 与既有六个投影取值构成完整的筛选词表，未知值仍拒绝
        self.assertEqual(set(self.aq._AVAILABILITY_FILTERS), set(self.aq._AVAIL_RANK) | {"unavailable"})
        self.assertEqual(self.aq._AGENT_FILTERS, ("any", "only"))
        self.assertError(self.call("list", 2, filter={"availability": "gone"}), "invalid_input")

    def test_cursor_binding_covers_the_new_filter_keys(self):
        """新键进入游标的筛选哈希：任一新键取值不同即 cursor_mismatch；键与值都相同（显式缺省值与省略等价）
        可以续页且不重不漏。"""
        base = {"timeFrom": 0, "agent": "any"}
        whole = ids(self.items(1, filter=base))
        self.assertGreater(len(whole), 3)
        seen, cursor = [], None
        for _page_number in range(50):
            flt = dict(base) if cursor is None else {"timeFrom": 0}    # 续页改传显式缺省值：同一份筛选
            page = self.ok(self.call("list", 1, filter=flt, limit=3, cursor=cursor))
            seen += ids(page["items"])
            cursor = page["nextCursor"]
            if cursor is None:
                break
        else:
            self.fail("list 翻了 50 页仍有 nextCursor")
        self.assertEqual(seen, whole)
        self.assertEqual(len(set(seen)), len(seen))
        cursor = self.ok(self.call("list", 1, filter=dict(base), limit=3))["nextCursor"]
        self.assertIsNotNone(cursor)
        for flt in ({"timeFrom": 1, "agent": "any"}, {"timeFrom": 0, "agent": "only"},
                    {"timeFrom": 0, "availability": "unavailable"}, {"agent": "any"}, {}):
            with self.subTest(filter=flt):
                self.assertError(self.call("list", 1, filter=flt, limit=3, cursor=cursor),
                                 "invalid_input", "cursor_mismatch")


class P3ProjectionTests(_IndexCase):
    """Asset 投影的 sessionId / sessionTitle（数据分册 §5.8）：取选中引用（可用性最好、并列取最新、同一毫秒取
    part id 较小者）所属的根成员，只供界面展示与分组；其余会话只出现在引用列表里。"""

    def titles(self):
        return {member["sessionId"]: member["title"] for member in self.members(*self.alpha)}

    def test_every_projection_carries_its_main_session(self):
        titles = self.titles()
        for collection in (None, "references"):
            items = self.items(1, **({"filter": {"collection": collection}} if collection else {}))
            self.assertTrue(items)
            for item in items:
                refs = self.references(1, item["assetId"])
                self.assertIn(item["sessionId"], titles)                       # 根成员必在成员清单里
                self.assertIn(item["sessionId"], {ref["sessionId"] for ref in refs})
                self.assertEqual(item["sessionTitle"], titles[item["sessionId"]])
                detail = self.ok(self.call("detail", 1, assetId=item["assetId"]))["asset"]
                self.assertEqual((detail["sessionId"], detail["sessionTitle"]),
                                 (item["sessionId"], item["sessionTitle"]))

    def test_multi_session_entity_projects_only_the_main_session(self):
        """同一条资源被多个会话引用：投影里只有主会话（并列可用取最新——fork 的继承消息更晚），
        另一个会话只在引用列表里出现。"""
        fx = self.fx
        everything = self.items(1)
        multi = one(everything, lambda item: {ref["sessionId"] for ref in self.references(1, item["assetId"])}
                    == {fx.sessions["alpha-main"], fx.sessions["alpha-fork"]}, "跨会话实体")
        refs = self.references(1, multi["assetId"])
        self.assertEqual(sorted(ref["sessionId"] for ref in refs),
                         sorted([fx.sessions["alpha-fork"], fx.sessions["alpha-main"]]))
        fork_ref = one(refs, lambda ref: ref["sessionId"] == fx.sessions["alpha-fork"], "fork 的引用")
        self.assertEqual(fork_ref["inherited"], True)
        self.assertEqual((multi["sessionId"], multi["sessionTitle"]),
                         (fx.sessions["alpha-fork"], "T alpha-fork"))
        self.assertEqual(multi["lastSeenAt"], fork_ref["time"])

    def test_selected_reference_prefers_availability_over_recency(self):
        """可用性优先于时间：晚扫到的引用绑定不成立（missing），主会话仍是可读那份所属的根成员——
        严格沿用既有的选中引用规则，不另用「最新引用」。"""
        fx = self.fx
        fx.message("alpha-formats", [("file", file_part(fx.uris["paste-a"], "foreign.png"))])   # 更晚、missing
        fx._con.commit()
        self.reopen(2, "alpha-formats", "alpha-main")
        merged = one(self.items(2), lambda item: item["referenceCount"] == 2, "一份可读一份缺失的实体")
        times = {ref["sessionId"]: ref["time"] for ref in self.references(2, merged["assetId"])}
        self.assertGreater(times[fx.sessions["alpha-formats"]], times[fx.sessions["alpha-main"]])
        self.assertEqual((merged["availability"], merged["sessionId"], merged["sessionTitle"]),
                         ("available", fx.sessions["alpha-main"], "T alpha-main"))

    def test_archived_member_can_be_the_main_session(self):
        self.reopen(2, archived=("alpha-legacy-id",))
        legacy = self.by_name(2, "legacy.png")
        self.assertEqual((legacy["sessionId"], legacy["sessionTitle"]),
                         (self.fx.sessions["alpha-legacy-id"], "T alpha-legacy-id"))
        ref = one(self.references(2, legacy["assetId"]), lambda candidate: True, "唯一引用")
        self.assertTrue(ref["archived"])

    def test_session_scope_projects_the_single_member(self):
        fx = self.fx
        scope = {"kind": "session", "host": "zcode", "hostId": "local", "sessionId": fx.sessions["alpha-main"],
                 "workspaceKey": ALPHA_DIR}
        self.ok(self.open(2, self.members("alpha-main"), scope=scope))
        items = self.items(2)
        self.assertTrue(items)
        for item in items:
            self.assertEqual((item["sessionId"], item["sessionTitle"]),
                             (fx.sessions["alpha-main"], "T alpha-main"))


class ContentTests(_IndexCase):
    def upload_all(self, *uploads):
        for label, filename, payload, mime in uploads:
            self.fx.upload("alpha-formats", label, filename, payload, mime=mime)
        self.fx._con.commit()
        self.reopen(2, "alpha-formats")

    def test_thumbnail_and_image_modes_return_bounded_bytes(self):
        payload = self.fxm.tiny_png(3, 3)
        item = self.by_name(1, "workflow.png")
        for mode in ("thumbnail", "image"):
            with self.subTest(mode=mode):
                out = self.content(item["assetId"], mode)
                self.assertEqual((out["state"], out["mode"], out["mime"], out["sizeBytes"], out["width"], out["height"]),
                                 ("ok", mode, "image/png", len(payload), 3, 3))
                self.assertEqual(base64.b64decode(out["data"]), payload)
        self.assertEqual(self.content(item["assetId"], "metadata"),
                         {"state": "ok", "mode": "metadata", "mime": "image/png", "sizeBytes": len(payload),
                          "width": 3, "height": 3})

    def test_text_mode_serves_text_like_content_only(self):
        report = self.by_name(1, "report.md")
        self.assertEqual(self.content(report["assetId"], "text"),
                         {"state": "ok", "mode": "text", "text": "# synthetic report\n", "truncated": False,
                          "sizeBytes": 19})
        self.assertEqual(self.content(report["assetId"], "thumbnail"),
                         {"state": "unsupported_mime", "reason": "not_image", "mode": "thumbnail"})
        self.assertEqual(self.content(self.by_name(1, "workflow.png")["assetId"], "text"),
                         {"state": "unsupported_mime", "reason": "not_text", "mode": "text"})
        small = self.content(self.by_name(1, "small.txt")["assetId"], "text")        # 内嵌全文附件
        self.assertEqual((small["text"], small["truncated"]), ("small text attachment\n", False))
        self.assertEqual(self.content(self.by_name(1, "pasted-note.txt")["assetId"], "text")["text"],
                         "inline data url attachment\n")
        self.assertEqual(self.content(self.by_name(1, "small.txt")["assetId"], "metadata"),
                         {"state": "ok", "mode": "metadata", "mime": "text/plain", "sizeBytes": 22})

    def test_content_budgets(self):
        raw = os.urandom(2200000)                        # 比 2 MiB 的缩略图源上限略大，远低于 20 MiB 的原图上限
        big = png_bytes(1000, 700, raw)
        self.upload_all(("big-image", "big.png", big, "image/png"),
                        ("huge-dimensions", "huge.png", png_bytes(10000, 10000), "image/png"),
                        ("fine-dimensions", "fine.png", png_bytes(6000, 6000), "image/png"),
                        ("long-text", "long.txt", b"line\n" * 20000, "text/plain"),
                        ("edge-text", "edge.txt", b"x" * 65536, "text/plain"),
                        ("json-file", "data.json", b'{"k": 1}', "application/json"))
        self.assertEqual(self.content(self.by_name(2, "big.png")["assetId"], "thumbnail", 2),
                         {"state": "too_large", "reason": "too_large", "mode": "thumbnail"})
        image = self.content(self.by_name(2, "big.png")["assetId"], "image", 2)
        self.assertEqual((image["state"], image["sizeBytes"]), ("ok", len(big)))
        self.assertEqual(base64.b64decode(image["data"]), big)
        for mode in ("thumbnail", "image"):              # 像素超限：不送到页面解码
            self.assertEqual(self.content(self.by_name(2, "huge.png")["assetId"], mode, 2),
                             {"state": "too_large", "reason": "too_large", "mode": mode})
        self.assertEqual(self.content(self.by_name(2, "fine.png")["assetId"], "thumbnail", 2)["width"], 6000)
        long_text = self.content(self.by_name(2, "long.txt")["assetId"], "text", 2)
        self.assertEqual((long_text["state"], long_text["truncated"], long_text["sizeBytes"]), ("ok", True, 100000))
        self.assertLessEqual(len(long_text["text"].encode("utf-8")), 65536)
        self.assertEqual(long_text["text"], ("line\n" * 20000).encode("utf-8")[:65536].decode("utf-8", "ignore"))
        edge = self.content(self.by_name(2, "edge.txt")["assetId"], "text", 2)
        self.assertEqual((edge["truncated"], edge["sizeBytes"]), (False, 65536))
        self.assertEqual(self.content(self.by_name(2, "data.json")["assetId"], "text", 2)["text"], '{"k": 1}')

    def test_unservable_content_is_refused_with_a_reason(self):
        png = self.fxm.tiny_png(4, 4)
        html = b"<html><body>x</body></html>"
        self.upload_all(("mismatch", "looks-text.txt", png, "text/plain"),
                        ("html", "page.html", html, "text/html"),
                        ("svg", "logo.svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>", "image/svg+xml"),
                        ("bmp", "dot.bmp", b"BM" + b"\x00" * 20, "image/bmp"),
                        ("binary", "bin.txt", b"\xff\xfe\x00ab", "text/plain"),
                        ("controls", "ctl.txt", b"\x01\x02" * 30, "text/plain"))
        expect = {
            "looks-text.txt": "mime_mismatch",       # 声明 text/plain、魔数是 PNG
            "page.html": "not_text",                 # HTML 只做文本回退：不给文本，走外部打开
            "logo.svg": "not_text",
            "dot.bmp": "not_text",
            "bin.txt": "not_text",                   # 非 UTF-8
            "ctl.txt": "not_text",                   # 控制字符占比过高
        }
        for name, reason in expect.items():
            asset_id = self.by_name(2, name)["assetId"]
            with self.subTest(name=name):
                out = self.content(asset_id, "text", 2)
                self.assertEqual((out["state"], out["reason"]), ("unsupported_mime", reason), out)
                self.assertNotIn("text", out)
                self.assertNotIn("data", out)
        for name in ("logo.svg", "dot.bmp"):         # 认不出尺寸的图片格式不发送字节
            self.assertEqual(self.content(self.by_name(2, name)["assetId"], "thumbnail", 2),
                             {"state": "unsupported_mime", "reason": "unknown_image_format", "mode": "thumbnail"})
        for mode in ("thumbnail", "image", "text", "metadata"):
            self.assertEqual(self.content(self.by_name(2, "looks-text.txt")["assetId"], mode, 2)["reason"], "mime_mismatch")
        self.assertEqual(self.content(self.by_name(2, "page.html")["assetId"], "metadata", 2),
                         {"state": "ok", "mode": "metadata", "mime": "text/html", "sizeBytes": len(html)})
        self.assertEqual(self.by_name(2, "page.html")["type"], "web")

    def test_oversized_text_is_truncated_to_the_budget_and_declared_partial(self):
        """文本超过 64 KiB：给前缀并标 partial（总纲 §7「都声明是否 partial」），不是一律 too_large；
        元信息模式只需文件头与按容器长度换算的完整字节数，超大文件同样给得出。"""
        raw = os.urandom(2200000)
        big_png = png_bytes(1000, 700, raw)
        self.upload_all(("long-text", "long.txt", b"line\n" * 20000, "text/plain"),
                        ("cjk", "cjk.txt", "中".encode("utf-8") * 40000, "text/plain"),
                        ("big-image", "big.png", big_png, "image/png"))
        self.fx.inline_data_attachment("alpha-formats", "inline-long.txt", b"ab\n" * 30000, "text/plain")
        self.fx._con.commit()
        self.reopen(3, "alpha-formats")
        long_text = self.content(self.by_name(3, "long.txt")["assetId"], "text", 3)
        self.assertEqual((long_text["state"], long_text["truncated"], long_text["sizeBytes"]), ("ok", True, 100000))
        self.assertEqual(long_text["text"], ("line\n" * 20000).encode("utf-8")[:65536].decode("utf-8"))
        cjk = self.content(self.by_name(3, "cjk.txt")["assetId"], "text", 3)
        self.assertEqual((cjk["state"], cjk["truncated"], cjk["sizeBytes"]), ("ok", True, 120000))
        encoded = cjk["text"].encode("utf-8")
        self.assertLessEqual(len(encoded), 65536)
        self.assertEqual((len(encoded) % 3, cjk["text"]), (0, "中" * (len(encoded) // 3)))   # 切在多字节字符中间不残缺
        inline = self.content(self.by_name(3, "inline-long.txt")["assetId"], "text", 3)
        self.assertEqual((inline["state"], inline["truncated"], inline["sizeBytes"]), ("ok", True, 90000))
        self.assertLessEqual(len(inline["text"].encode("utf-8")), 65536)
        self.assertEqual(self.content(self.by_name(3, "long.txt")["assetId"], "metadata", 3),
                         {"state": "ok", "mode": "metadata", "mime": "text/plain", "sizeBytes": 100000})
        self.assertEqual(self.content(self.by_name(3, "big.png")["assetId"], "metadata", 3),
                         {"state": "ok", "mode": "metadata", "mime": "image/png", "sizeBytes": len(big_png),
                          "width": 1000, "height": 700})

    def test_embedded_preview_text_is_truncated_to_the_text_budget(self):
        """引用的内嵌预览全文超过 64 KiB：只给前缀并标 partial，完整字节数照报（不因「内嵌」就绕过文本预算）。"""
        text = "x" * (self.aq.TEXT_MAX_BYTES + 10)
        self.fx.mention("alpha-main", DATA_DIR + "/long-preview.txt", text)
        self.fx._con.commit()
        self.reopen(2, "alpha-main")
        item = one(self.items(2, filter={"collection": "references"}), lambda entry: entry["name"] == "long-preview.txt",
                   "带超长内嵌预览的引用")
        out = self.content(item["assetId"], "text", 2)
        self.assertEqual((out["state"], out["truncated"], out["sizeBytes"]), ("ok", True, len(text)))
        self.assertEqual(out["text"], "x" * self.aq.TEXT_MAX_BYTES)

    def test_image_with_a_valid_signature_but_no_dimensions_is_refused(self):
        """魔数认得出、尺寸解析不出（只有签名的 PNG、没有帧头的 JPEG）：unsupported_mime / unknown_image_format，不是崩溃。"""
        self.fx.upload("alpha-formats", "sig-only", "sig-only.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * 40,
                       mime="image/png")
        self.fx.upload("alpha-formats", "no-frame", "no-frame.jpg", b"\xff\xd8\xff" + b"\x00" * 30, mime="image/jpeg")
        self.fx._con.commit()
        self.reopen(2, "alpha-formats")
        for name in ("sig-only.png", "no-frame.jpg"):
            with self.subTest(name=name):
                self.assertEqual(self.content(self.by_name(2, name)["assetId"], "thumbnail", 2),
                                 {"state": "unsupported_mime", "reason": "unknown_image_format", "mode": "thumbnail"})

    def test_binary_bytes_declared_as_text_are_not_served_as_text(self):
        """声明是文本、字节不是合法 UTF-8（也不是认得出的魔数）：unsupported_mime / not_text——不丢字节硬解。"""
        self.fx.upload("alpha-formats", "binary-text", "binary.txt", b"\x80\x81\xfe\xff" * 30, mime="text/plain")
        self.fx._con.commit()
        self.reopen(2, "alpha-formats")
        self.assertEqual(self.content(self.by_name(2, "binary.txt")["assetId"], "text", 2),
                         {"state": "unsupported_mime", "reason": "not_text", "mode": "text"})

    def test_container_prefix_decode_reads_only_the_head(self):
        big_raw = os.urandom(300000)
        path = self.fx.artifact_path("alpha-main", "upload-report")
        payload = b"# synthetic report\n"                      # upload-report 落盘的内容
        full = self.aq.decode_container(str(path), 1024 * 1024, root=str(self.fx.artifacts_dir))
        self.assertEqual((full["state"], full["sizeBytes"], "truncated" in full), ("ok", len(payload), False))
        bounded = self.aq.decode_container(str(path), 2, truncate=True)
        self.assertEqual((bounded["state"], bounded["sizeBytes"], bounded["truncated"], bounded["data"]),
                         ("ok", len(payload), True, payload[:2]))
        self.assertEqual(self.aq.decode_container(str(path), 2)["state"], "too_large")       # 缺省不截断
        oversized = self.fx.home / "huge-container.txt"
        oversized.write_bytes(b"data:image/png;base64," + base64.b64encode(big_raw))
        out = self.aq.decode_container(str(oversized), 1000, truncate=True)
        self.assertEqual((out["state"], out["truncated"], out["sizeBytes"], len(out["data"])),
                         ("ok", True, len(big_raw), 1002))
        self.assertEqual(out["data"], big_raw[:1002])
        padded = self.fx.home / "padded.txt"
        padded.write_bytes(b"data:text/plain;base64," + base64.b64encode(b"z" * 5001))       # 一个填充位
        out = self.aq.decode_container(str(padded), 100, truncate=True)
        self.assertEqual((out["state"], out["sizeBytes"]), ("ok", 5001))

    def test_zero_dimension_image_is_refused(self):
        self.fx.upload("alpha-formats", "zero", "zero.png", png_bytes(0, 0), mime="image/png")
        self.fx._con.commit()
        self.reopen(2, "alpha-formats")
        self.assertEqual(self.content(self.by_name(2, "zero.png")["assetId"], "thumbnail", 2),
                         {"state": "unsupported_mime", "reason": "invalid_dimensions", "mode": "thumbnail"})

    def test_missing_artifact_has_no_content_in_any_mode(self):
        missing = one(self.items(1), lambda item: item["availability"] == "missing", "缺失的 artifact")
        for mode in ("thumbnail", "image", "text", "metadata"):
            with self.subTest(mode=mode):
                self.assertEqual(self.content(missing["assetId"], mode),
                                 {"state": "artifact_missing", "reason": "artifact_missing", "mode": mode})

    def test_reference_content_is_the_embedded_preview_only(self):
        notes, _ref = self.reference("notes.txt")
        self.assertEqual(self.content(notes["assetId"], "text"),
                         {"state": "ok", "mode": "text", "text": "line one\nline two\n", "truncated": False,
                          "sizeBytes": 18})
        big, _ref = self.reference("big.py")
        self.assertEqual(self.content(big["assetId"], "text")["truncated"], True)   # 宿主内嵌的就是截断的预览
        self.assertEqual(self.content(notes["assetId"], "thumbnail"),
                         {"state": "unavailable", "reason": "reference_only", "mode": "thumbnail"})
        self.assertEqual(self.content(notes["assetId"], "metadata"),
                         {"state": "ok", "mode": "metadata", "mime": "text/plain", "sizeBytes": 18})
        archive, _ref = self.reference("archive.zip")                                 # local_ref：宿主没有内嵌预览
        self.assertEqual(self.content(archive["assetId"], "text"),
                         {"state": "unavailable", "reason": "no_embedded_preview", "mode": "text"})

    def test_denied_reference_gives_nothing_not_even_the_embedded_preview(self):
        fx = self.fx
        fx.mention("alpha-main", str(fx.home / ".zcode" / "cli" / "config.json"), "{}")
        fx._con.commit()
        self.reopen(2, "alpha-main")
        denied = one(self.items(2, filter={"collection": "references"}),
                     lambda item: item["availability"] == "denied", "被拒绝的引用")
        self.assertEqual((denied["availabilityReason"], denied["hasContent"]), ("deny_host_data", False))
        self.assertEqual(self.content(denied["assetId"], "text", 2),
                         {"state": "denied", "reason": "deny_host_data", "mode": "text"})
        self.assertEqual(self.content(denied["assetId"], "metadata", 2)["state"], "denied")

    def test_content_request_validation(self):
        asset_id = self.by_name(1, "report.md")["assetId"]
        for mode in ("raw", "", "TEXT", 5, None, ["text"]):
            with self.subTest(mode=mode):
                self.assertError(self.call("content", 1, assetId=asset_id, mode=mode), "invalid_input", "bad_mode")
        for bad_id in ("a" + "0" * 32, "../../etc/passwd", 5, ["a"]):
            with self.subTest(assetId=bad_id):
                self.assertError(self.call("content", 1, assetId=bad_id, mode="text"), "stale_generation", "unknown_asset")
        self.assertError(self.call("content", 1, mode="text"), "invalid_input", "missing_field")
        self.assertError(self.call("content", 1, assetId=asset_id, mode="text", path="/etc/passwd"),
                         "invalid_input", "unknown_key")


class ReferenceActionTests(_IndexCase):
    def test_check_reference_reports_existence_and_change(self):
        _item, notes = self.reference("notes.txt")
        self.assertEqual(notes["availability"], "unknown")                 # 缺省不读盘
        self.assertEqual(self.payload(self.ok(self.call("check_reference", 1, refId=notes["refId"]))),
                         {"exists": True, "sizeBytes": 18, "changed": False})
        _item, big = self.reference("big.py")
        self.assertEqual(self.payload(self.ok(self.call("check_reference", 1, refId=big["refId"]))),
                         {"exists": True, "sizeBytes": 300, "changed": True})     # 宿主只记了预览的 50 字节
        detail = self.ok(self.call("detail", 1, assetId=big["assetId"]))["asset"]
        self.assertEqual((detail["availability"], detail["availabilityReason"]), ("changed", "changed"))
        changed = self.ok(self.call("list", 1, filter={"collection": "references", "availability": "changed"}))
        self.assertEqual([item["name"] for item in changed["items"]], ["big.py"])
        os.remove(self.fx.files["alpha-notes"])                            # 文件被删：引用保留，标缺失
        self.assertEqual(self.payload(self.ok(self.call("check_reference", 1, refId=notes["refId"]))),
                         {"exists": False, "changed": False})
        detail = self.ok(self.call("detail", 1, assetId=notes["assetId"]))["asset"]
        self.assertEqual((detail["availability"], detail["availabilityReason"]), ("missing", "local_missing"))
        self.reopen(1)                                                     # 同代际刷新清除核对结果
        _item, big = self.reference("big.py")
        self.assertEqual(big["availability"], "unknown")

    def test_check_reference_refuses_what_it_must_not_touch(self):
        fx = self.fx
        fx.mention("alpha-main", str(fx.home / ".ssh" / "id_rsa"), "-----BEGIN-----")
        fx.message("alpha-main", [("file", {
            "type": "file", "mime": "text/plain", "filename": "rel.txt", "url": "docs/rel.txt",
            "source": {"type": "file", "path": "docs/rel.txt"},
            "metadata": {"storageKind": "inline", "preview": {"text": "relative", "truncated": False}}})])
        fx._con.commit()
        self.reopen(2, "alpha-main")
        _item, secret = self.reference("id_rsa", generation=2)
        self.assertEqual(secret["availability"], "denied")
        self.assertError(self.call("check_reference", 2, refId=secret["refId"]), "denied", "deny_sensitive_dir")
        _item, relative = self.reference("rel.txt", generation=2)
        self.assertError(self.call("check_reference", 2, refId=relative["refId"]), "unavailable", "relative_path")
        upload = self.by_name(2, "report.md")
        self.assertError(self.call("check_reference", 2, refId=self.references(2, upload["assetId"])[0]["refId"]),
                         "invalid_input", "not_a_reference")
        self.assertError(self.call("check_reference", 2, refId="r" + "0" * 32), "stale_generation", "unknown_reference")
        self.assertError(self.call("check_reference", 2, refId=5), "stale_generation", "unknown_reference")

    def test_locator_resolves_again_at_call_time(self):
        fx = self.fx
        report = self.by_name(1, "report.md")
        out = self.payload(self.ok(self.call("locator", 1, assetId=report["assetId"])))
        # 动作分册 §3.1：加性字段 collection；artifact 没有文件引用副本，file 缺席
        self.assertEqual(sorted(out), ["collection", "kind", "mime", "path", "sizeBytes", "suggestedName"])
        self.assertEqual((out["kind"], out["suggestedName"], out["mime"], out["collection"]),
                         ("artifact", "report.md", "text/markdown", "default"))
        self.assertNotIn("file", out)
        # sizeBytes 是盘上容器文件的大小：主进程据此复核真实文件
        self.assertEqual(out["sizeBytes"], fx.artifact_path("alpha-main", "upload-report").stat().st_size)
        self.assertEqual(Path(out["path"]).parent, fx.artifact_path("alpha-main", "upload-report").parent)
        inline = self.payload(self.ok(self.call("locator", 1, assetId=self.by_name(1, "small.txt")["assetId"])))
        self.assertEqual(sorted(inline), ["collection", "kind", "mime", "partId", "suggestedName"])
        self.assertEqual((inline["kind"], inline["suggestedName"], inline["mime"], inline["collection"]),
                         ("inline", "small.txt", "text/plain", "default"))
        self.assertNotIn("file", inline)               # url 是夹具里不存在的合成路径：file 缺席
        self.assertTrue(inline["partId"].startswith("part_"))
        notes, _ref = self.reference("notes.txt")
        reference = self.payload(self.ok(self.call("locator", 1, assetId=notes["assetId"])))
        # 按 Path 比位置而不比字面串：引用类路径是 §7.3 的规范化路径，Windows 上折成正斜杠（盘符大写），
        # 夹具路径是系统原生分隔符（与上一段 artifact 路径的比法一致）
        self.assertEqual((reference["kind"], Path(reference["path"]), reference["collection"]),
                         ("reference", Path(fx.files["alpha-notes"]), "references"))
        # kind: "reference" 的 path 与 file.path 是同一个值；副本记录的大小（18）与此刻相等 → changed 假
        self.assertEqual(reference["file"], {"path": reference["path"], "sizeBytes": 18, "changed": False})
        missing = one(self.items(1), lambda item: item["availability"] == "missing", "缺失的 artifact")
        self.assertError(self.call("locator", 1, assetId=missing["assetId"]), "artifact_missing", "artifact_missing")
        self.assertError(self.call("locator", 1, assetId="a" + "0" * 32), "stale_generation", "unknown_asset")

    def test_locator_refuses_denied_references_without_leaking_the_path(self):
        fx = self.fx
        fx.mention("alpha-main", str(fx.home / ".zcode" / "cli" / "config.json"), "{}")
        fx._con.commit()
        self.reopen(2, "alpha-main")
        denied = one(self.items(2, filter={"collection": "references"}), lambda item: item["availability"] == "denied",
                     "被拒绝的引用")
        response = self.call("locator", 2, assetId=denied["assetId"])
        self.assertError(response, "denied", "deny_host_data")
        self.assertNotIn(str(fx.home), json.dumps(response))

    def test_locator_and_content_recheck_the_file_every_time(self):
        """扫描期的可用性只是存储层快照：定位与读取每次重新解析并做安全打开检查，不缓存结论。"""
        fx = self.fx
        if not fx.caps["symlink"]:
            self.skipTest("此平台不允许创建符号链接：条目被换成链接的负例缺席")
        target = fx.home / "outside.png"
        target.write_bytes(self.fxm.tiny_png(2, 2))
        path = fx.artifact_path("alpha-main", "upload-report")
        os.remove(str(path))
        os.symlink(str(target), str(path))
        report = self.by_name(1, "report.md")
        self.assertEqual(report["availability"], "available")              # 索引里还是扫描时的结论
        self.assertError(self.call("locator", 1, assetId=report["assetId"]), "unavailable", "not_regular_file")
        self.assertEqual(self.content(report["assetId"], "thumbnail"),
                         {"state": "unavailable", "reason": "not_regular_file", "mode": "thumbnail"})
        self.reopen(1)                                                     # 刷新后索引跟上
        self.assertEqual(self.by_name(1, "report.md")["availabilityReason"], "not_regular_file")

    def test_check_and_locator_recheck_authorization_at_call_time(self):
        """读取时的授权复核：引用的来源会话、artifact 的 URI 会话都必须仍在授权集合里——
            扫描时得到的结论不靠记忆，授权一撤，核对与定位立即失效，不去读盘。"""
        index = self.worker.index
        _item, notes = self.reference("notes.txt")
        note_ref = index.by_ref_id[notes["refId"]]
        report_ref = index.by_ref_id[self.references(1, self.by_name(1, "report.md")["assetId"])[0]["refId"]]
        index.authorized.discard(note_ref.origin_session_id)
        self.assertError(self.call("check_reference", 1, refId=notes["refId"]), "unavailable", "not_authorized")
        index.authorized.discard(report_ref.artifact[0])
        self.assertError(self.call("locator", 1, assetId=report_ref.entity.asset_id), "unavailable", "not_authorized")
        index.authorized.add(report_ref.artifact[0])
        index.authorized.add(note_ref.origin_session_id)
        self.ok(self.call("check_reference", 1, refId=notes["refId"]))            # 授权恢复即恢复

    def test_check_reference_marks_a_path_that_is_no_longer_a_regular_file(self):
        """引用的路径现在是个目录：核对如实报「存在、大小没变」，引用标 unsupported / not_regular_file。"""
        _item, notes = self.reference("notes.txt")
        os.remove(self.fx.files["alpha-notes"])
        os.mkdir(self.fx.files["alpha-notes"])
        self.assertEqual(self.payload(self.ok(self.call("check_reference", 1, refId=notes["refId"]))),
                         {"exists": True, "changed": False})
        detail = self.ok(self.call("detail", 1, assetId=notes["assetId"]))["asset"]
        self.assertEqual((detail["availability"], detail["availabilityReason"]),
                         ("unsupported", "not_regular_file"))

    def test_locator_does_not_trust_the_directory_listing_alone(self):
        """定位符的安全打开是独立的一道：目录枚举之后、打开之前条目被换成指向根外的符号链接，
        定位符拒绝且不带路径。用解析器入口的替身确定性地造出这个窗口。"""
        fx = self.fx
        if not fx.caps["symlink"]:
            self.skipTest("此平台不允许创建符号链接（fx.caps.symlink=False）")
        outside = fx.home / "outside-locator.png"
        outside.write_bytes(b"outside")
        real_resolve = self.aq.resolve_artifact_entry
        swapped = []

        def swapping_resolve(root, session_id, artifact_id):
            entry = real_resolve(root, session_id, artifact_id)
            os.remove(entry["path"])
            os.symlink(str(outside), entry["path"])
            swapped.append(entry["path"])
            return entry

        report = self.by_name(1, "report.md")
        with mock.patch.object(self.aq, "resolve_artifact_entry", swapping_resolve):
            response = self.call("locator", 1, assetId=report["assetId"])
        self.assertEqual(len(swapped), 1, "窗口确实走到了解析这一步")
        self.assertError(response, "unavailable", "not_regular_file")
        self.assertNotIn(str(fx.home), json.dumps(response))

    def test_invalid_artifact_uri_copies_fail_with_their_own_reason_on_every_read_path(self):
        """URI 不合法的 artifact 副本没有会话目录可查：content 的四种模式与 locator 都回它自己的原因（invalid_uri），
            不是内部错误；同范围里别的资源照常可用。"""
        fx = self.fx
        fx.message("alpha-formats", [("file", file_part("zcode-artifact://sess_x/not-an-id", "broken.png"))])
        fx._con.commit()
        self.reopen(2, "alpha-formats", "alpha-main")
        broken = self.by_name(2, "broken.png")
        self.assertEqual((broken["availability"], broken["availabilityReason"]), ("unsupported", "invalid_uri"))
        for mode in ("metadata", "thumbnail", "image", "text"):
            with self.subTest(mode=mode):
                self.assertEqual(self.payload(self.ok(self.call("content", 2, assetId=broken["assetId"], mode=mode))),
                                 {"state": "unavailable", "reason": "invalid_uri", "mode": mode})
                self.assertError(self.call("locator", 2, assetId=broken["assetId"]), "unavailable", "invalid_uri")
        self.assertEqual(self.content(self.by_name(2, "report.md")["assetId"], "metadata", 2)["state"], "ok")


class StaticContractTests(unittest.TestCase):
    """模块的静态契约：只读、SQL 全是常量、预算与错误码不越界（数据分册 §3、§5.1、§9）。"""

    @classmethod
    def setUpClass(cls):
        cls.source = MODULE.read_text(encoding="utf-8")
        cls.tree = ast.parse(cls.source)
        cls.owners = {}
        for node in ast.walk(cls.tree):
            for child in ast.iter_child_nodes(node):
                cls.owners[child] = node
        cls.calls = [node for node in ast.walk(cls.tree) if isinstance(node, ast.Call)]

    def attribute_calls(self, name):
        return [call for call in self.calls if isinstance(call.func, ast.Attribute) and call.func.attr == name]

    def test_sql_is_constant_select_only_and_parameterized(self):
        literals = [node for node in ast.walk(self.tree) if isinstance(node, ast.Constant) and isinstance(node.value, str)
                    and re.match(r"(?is)^\s*(select|pragma)\b", node.value)]
        self.assertGreaterEqual(len(literals), 10)
        for node in literals:
            with self.subTest(sql=node.value[:48]):
                self.assertIsNone(enclosing_function(self.owners, node), "SQL 字面量只能出现在模块层常量里")
                lowered = node.value.lower()
                self.assertNotIn("model_usage", lowered)
                self.assertIsNone(re.search(r"\b(insert|update|delete|drop|alter|attach|create|like|glob)\b", lowered),
                                 node.value)
        executes = self.attribute_calls("execute") + self.attribute_calls("executescript") \
            + self.attribute_calls("executemany")
        self.assertGreaterEqual(len(executes), 3)          # 其余语句都经 `_execute(con, sql, params)`
        for call in executes:
            with self.subTest(call=ast.dump(call)[:70]):
                self.assertEqual(call.func.attr, "execute")
                self.assertTrue(call.args)
                self.assertIsInstance(call.args[0], (ast.Name, ast.Subscript, ast.Constant))   # 不拼接、不格式化

    def test_module_never_writes_or_spawns(self):
        imports = {alias.name for node in ast.walk(self.tree) if isinstance(node, ast.Import) for alias in node.names}
        self.assertTrue(imports.issubset({
            "base64", "bisect", "errno", "hashlib", "hmac", "json", "ntpath", "os", "posixpath", "re", "secrets",
            "sqlite3", "stat", "struct", "sys", "time", "unicodedata", "zusage"}), imports)      # zusage：同目录的只读连接工厂
        for call in self.calls:
            if isinstance(call.func, ast.Attribute):
                name = call.func.attr
                receiver = call.func.value
                on_os = isinstance(receiver, ast.Name) and receiver.id == "os"
                if name == "write":
                    on_stream = isinstance(receiver, ast.Name) and receiver.id == "stream"
                    on_stderr = isinstance(receiver, ast.Attribute) and receiver.attr == "stderr" \
                        and isinstance(receiver.value, ast.Name) and receiver.value.id == "sys"
                    self.assertTrue(on_stream or on_stderr, "只允许往应答流 / stderr 写：%s" % ast.dump(call.func))
                elif name in SIDE_EFFECT_METHODS or (on_os and name in OS_MUTATING_METHODS):
                    self.fail("只读数据层不允许调用 %s()" % ast.dump(call.func))
            elif isinstance(call.func, ast.Name):
                self.assertNotIn(call.func.id, ("eval", "exec", "compile", "__import__", "input"))
                if call.func.id == "open":                     # 内置 open 只许只读地读宿主配置
                    self.assertEqual([arg.value for arg in call.args[1:] if isinstance(arg, ast.Constant)], ["r"])
        for call in self.attribute_calls("open"):
            self.assertTrue(isinstance(call.func.value, ast.Name) and call.func.value.id == "os",
                            "只允许 os.open（带 O_NOFOLLOW 的安全打开）：%s" % ast.dump(call.func))

    def test_read_only_connection_comes_from_the_strict_factory(self):
        self.assertEqual(self.attribute_calls("connect"), [])
        self.assertEqual(self.source.count("zusage._open_ro_strict("), 1)

    def test_budgets_are_the_specified_constants(self):
        wanted = {
            "MAX_LIMIT": 60, "DEFAULT_LIMIT": 60, "MAX_REQUEST_BYTES": 65536, "MAX_OPEN_BYTES": 8 * 1024 * 1024,
            "MAX_MEMBERS": 20000, "MAX_TIMED_OUT": 100, "MAX_CHILD_DEPTH": 16, "SLICE_MS": 120,
            "OPEN_SLICE_MS": 250, "STATEMENT_TIMEOUT_MS": 5000, "MEMBER_BUDGET_MS": 5000,
            "THUMB_MAX_BYTES": 2 * 1024 * 1024, "IMAGE_MAX_BYTES": 20 * 1024 * 1024, "IMAGE_MAX_PIXELS": 40000000,
            "TEXT_MAX_BYTES": 65536, "INLINE_HASH_MAX_BYTES": 8 * 1024 * 1024, "DATA_URL_HEADER_MAX": 512,
            "PROTOCOL": 1}
        values = {}
        for node in self.tree.body:
            if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name) \
                    and node.targets[0].id in wanted:
                values[node.targets[0].id] = eval(compile(ast.Expression(node.value), "<budget>", "eval"),
                                                 {"__builtins__": {}}, {})
        self.assertEqual(values, wanted)

    def test_availability_rank_picks_the_most_usable_copy(self):
        """实体可用性取引用里最好的一个，次序：可用 > 未知 > 已变化 > 不支持 > 缺失 > 无权限（分册 §5.7）。"""
        ranks = [eval(compile(ast.Expression(node.value), "<rank>", "eval"), {"__builtins__": {}}, {})
                 for node in self.tree.body if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
                 and node.targets[0].id == "_AVAIL_RANK"]
        self.assertEqual(len(ranks), 1)
        self.assertEqual(sorted(ranks[0], key=ranks[0].get),
                         ["available", "unknown", "changed", "unsupported", "missing", "denied"])

    def test_error_codes_stay_inside_the_master_vocabulary(self):
        used = {"invalid_input"}
        for call in self.calls:
            if isinstance(call.func, ast.Name) and call.func.id == "AssetsQueryError" and call.args \
                    and isinstance(call.args[0], ast.Constant):
                function = enclosing_function(self.owners, call)
                if function is None or function.name not in RESOLVER_FUNCTIONS:
                    used.add(call.args[0].value)
        content_states = set()
        for node in ast.walk(self.tree):
            if not isinstance(node, ast.Dict):
                continue
            function = enclosing_function(self.owners, node)
            if function is None or function.name not in CONTENT_FUNCTIONS:
                continue
            for key, value in zip(node.keys, node.values):
                if isinstance(key, ast.Constant) and key.value == "state" and isinstance(value, ast.Constant) \
                        and value.value != "ok":
                    content_states.add(value.value)
        self.assertTrue({"unsupported_mime", "too_large", "unavailable", "denied"} <= content_states,
                        sorted(content_states))
        self.assertEqual(content_states - ERROR_CODES, set())             # 内容读取的失败态沿用同一词表
        self.assertTrue({"invalid_input", "stale_generation", "artifact_missing", "denied", "schema_unsupported",
                         "unavailable"} <= used, sorted(used))
        # 动作分册 §3.1：纯引用定位的读盘判定保持 worker 内部异常码 `unsupported`（符号链接 / 目录等非常规
        # 文件），由扩展进程映射成 unavailable——它是错误码词表之外唯一允许的内部码
        self.assertEqual(used - ERROR_CODES, {"unsupported"}, sorted(used - ERROR_CODES))

    def test_ops_and_main_entry(self):
        ops = None
        for node in self.tree.body:
            if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name) and node.targets[0].id == "_OP_KEYS":
                ops = tuple(key.value for key in node.value.keys)
        self.assertEqual(ops, ("ping", "open_scope", "snapshot", "list", "sessions", "detail", "references", "content",
                               "check_reference", "locator"))
        self.assertEqual(ops, tuple(load_modules("static")[0].OP_NAMES))
        self.assertIn('if __name__ == "__main__":', self.source)
        self.assertIn('if args != ["serve"]:', self.source)


if __name__ == "__main__":
    unittest.main()
