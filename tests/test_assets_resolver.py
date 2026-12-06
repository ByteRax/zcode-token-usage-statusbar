# -*- coding: utf-8 -*-
"""artifact 解析器与文件引用路径策略的对抗式回归矩阵。

覆盖对象是 `plugins/zcode-token-usage-statusbar/assets_query.py` 的纯函数层：`parse_artifact_uri`、
`sanitize_path_segment`、`resolve_artifact_root`、`classify_reference_path`、`normalize_mime`、
`asset_type_for`、`safe_display_name`、`sniff_mime`、`image_dimensions`、`parse_data_url_header`、
`resolve_artifact_entry`、`open_regular_file` 与 `decode_container`。

写法纪律（docs/rules/tests.md §3）：每个负例只改变目标守卫这一个条件，其余前置条件全部成立；
期望值按数据分册 §7 写，不按当前实现迁就；断言状态与 reason 都断，不只断 `is not None`。
分类矩阵与 URI 矩阵是纯字符串判断，路径形态固定为字面量，不依赖执行平台；文件系统类用例用
`tests/helpers/session_assets_fixture.py` 的合成库，平台能力缺失（symlink / hardlink / mkfifo /
O_NOFOLLOW）的负例按 `fx.caps` 与 `hasattr` 显式跳过并注明原因。

运行：python3 -B -m unittest tests/test_assets_resolver.py
"""
import base64
import json
import os
import stat
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

FIXTURE_SOURCE = Path(__file__).resolve().parent / "helpers" / "session_assets_fixture.py"
PLUGIN = ROOT / "plugins" / "zcode-token-usage-statusbar"
_SAVED_PATH = list(sys.path)
FIXTURE = load_module("session_assets_fixture_for_resolver", FIXTURE_SOURCE)
AQ = load_module("assets_query_resolver", PLUGIN / "assets_query.py")
sys.path[:] = _SAVED_PATH          # 被测模块为了 import 同目录的 zusage 改了 sys.path，不带给别的测试
del _SAVED_PATH

# 合法 artifact id（小写十六进制、8-4-4-4-12）与合法会话 id 的三种真实形态（数据分册 §7.2 第 2～3 步）
AID_OK = "tool-result-01234567-89ab-cdef-0123-456789abcdef"
AID_UPPER = "tool-result-01234567-89AB-cdef-0123-456789abcdef"
SID_PLAIN = "sess_01234567-89ab-cdef-0123-456789abcdef"
SID_SUBAGENT = "sess_subagent_agent_01234567-89ab-cdef-0123-456789abcdef"
SID_LEGACY = "session_" + "a" * 32
PREFIX = "zcode-artifact://"

# classify_reference_path 只做字符串判断、不访问文件系统（分册 §7.3），所以 home 与被测路径用同一族的
# 字面量即可，在哪个平台上跑结果都一致；这两个路径不需要真实存在。
HOME_POSIX = "/tmp/zu-assets-home"
HOME_WIN = r"C:\Users\w"


def uri_for(session_id, artifact_id=AID_OK):
    return PREFIX + session_id + "/" + artifact_id


def host_segment_rule(value):
    """宿主规则的独立参照实现：JS 的 `value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "unknown"`。
    逐 Unicode 码位判断，增补平面字符占两个 UTF-16 码元、各替换一次——与被测实现不同构，防同源错译。"""
    units = []
    for ch in value:
        if ord(ch) >= 0x10000:
            units.append("_")
            units.append("_")
        elif (ch.isascii() and ch.isalnum()) or ch in "._-":
            units.append(ch)
        else:
            units.append("_")
    return "".join(units)[:120] or "unknown"


def assert_error(self, callable_body, code, reason):
    """断言 `AssetsQueryError` 的错误码与静态 reason 都对上。"""
    with self.assertRaises(AQ.AssetsQueryError) as caught:
        callable_body()
    self.assertEqual(caught.exception.code, code, "错误码不符: %s" % caught.exception.code)
    self.assertEqual(caught.exception.reason, reason, "reason 不符: %r" % (caught.exception.reason,))


def link_target_for_compare(value, nt=None):
    """符号链接目标的比较形态：Windows 的 os.readlink 对绝对目标返回 `\\?\\`（UNC 是 `\\?\\UNC\\`）扩展前缀
    形态，剥掉前缀再按平台 normcase/normpath 比较；POSIX 上读到的就是创建时存入的字符串，原值 normpath
    行为不变。全语义验证在 CI windows runner。"""
    if nt is None:
        nt = os.name == "nt"
    if nt:
        if value.startswith("\\\\?\\UNC\\"):
            value = "\\\\" + value[len("\\\\?\\UNC\\"):]
        elif value.startswith("\\\\?\\"):
            value = value[len("\\\\?\\"):]
    return os.path.normcase(os.path.normpath(value))


class ParseArtifactUriTests(unittest.TestCase):
    """`parse_artifact_uri` 的 URI 拒绝矩阵（分册 §7.2 第 1～3 步，总纲 §9 加严一/二）。"""

    def test_accepts_well_formed_uri(self):
        self.assertEqual(AQ.parse_artifact_uri(uri_for(SID_PLAIN)), (SID_PLAIN, AID_OK))

    def test_accepts_three_real_session_id_forms(self):
        """真库并存的三种会话 id（总纲 §9 加严一的动机）：只认 `sess_<uuid>` 会让旧形态整体消失。"""
        for sid in (SID_PLAIN, SID_SUBAGENT, SID_LEGACY):
            with self.subTest(session=sid[:24]):
                self.assertEqual(AQ.parse_artifact_uri(uri_for(sid)), (sid, AID_OK))

    def test_decodes_percent_encoding_exactly_once(self):
        """宿主写入时逐组件 `encodeURIComponent`：`%5F` 解一次回 `_` 后必须过会话 id 正则。"""
        self.assertEqual(AQ.parse_artifact_uri(uri_for("sess%5Fabc")), ("sess_abc", AID_OK))

    def test_rejects_double_encoding(self):
        """`%25` 解一次后仍是 `%`，组件里不允许 `%`：不能解两次（防双解码绕过）。"""
        for encoded in ("sess%252Fabc", "sess%255Fabc"):
            with self.subTest(encoded=encoded):
                self.assertIsNone(AQ.parse_artifact_uri(uri_for(encoded)))

    def test_rejects_malformed_percent_escapes(self):
        """`%` 后面不是两位十六进制即拒绝（分册 §7.2 第 1 步「先确认是合法的百分号编码」）。"""
        for tail in ("sess_%ZZ", "sess_a%", "sess_%G1", "sess_a%2"):
            with self.subTest(tail=tail):
                self.assertIsNone(AQ.parse_artifact_uri(uri_for(tail)))

    def test_rejects_invalid_utf8_after_decode(self):
        """解码出的字节不是合法 UTF-8（`%FF`）即拒绝。"""
        self.assertIsNone(AQ.parse_artifact_uri(uri_for("sess_%FFabc")))

    def test_rejects_path_traversal_components(self):
        """`..%2F` 与明文 `../` 解码后都进不了会话 id 正则；不允许借组件边界穿越。"""
        for sid in ("sess_x%2F..%2Fy", "sess_a/../b", "sess_%2e%2e%2f"):
            with self.subTest(sid=sid):
                self.assertIsNone(AQ.parse_artifact_uri(uri_for(sid)))

    def test_encoded_dotdot_decodes_to_literal_name(self):
        """`%2e%2e` 只解一次：得到 `sess_..`（过正则），是单个目录名而不是 `..` 组件——
        穿越在正则处已不可能，`sess_..` 落地后也只是字面目录名（解析层由 sanitize 保证单组件）。"""
        self.assertEqual(AQ.parse_artifact_uri(uri_for("sess_%2e%2e")), ("sess_..", AID_OK))
        self.assertIsNone(AQ.parse_artifact_uri(uri_for("..")))

    def test_rejects_query_fragment_userinfo_and_port(self):
        """加严：不接受 userinfo、端口、查询串与片段。"""
        for tail in ("sess_a/%s?x=1" % AID_OK, "sess_a/%s#frag" % AID_OK,
                     "user@sess_a/%s" % AID_OK, "sess_a:8080/%s" % AID_OK):
            with self.subTest(tail=tail):
                self.assertIsNone(AQ.parse_artifact_uri(PREFIX + tail))

    def test_rejects_multi_segment_or_empty_components(self):
        for target in ("sess_a/%s/extra" % AID_OK, "sess_a/", "sess_a",
                       "/tool-result-x", "sess_a b/%s" % AID_OK, "sess_a/%s " % AID_OK,
                       "sess_a\\b/%s" % AID_OK):
            with self.subTest(target=target):
                self.assertIsNone(AQ.parse_artifact_uri(PREFIX + target))

    def test_rejects_uppercase_artifact_id(self):
        """加严二：宿主用 `crypto.randomUUID()` 生成，恒为小写带连字符；十六进制大写即拒绝。"""
        self.assertIsNone(AQ.parse_artifact_uri(uri_for(SID_PLAIN, AID_UPPER)))
        self.assertIsNone(AQ.parse_artifact_uri(uri_for(SID_PLAIN, AID_OK.upper())))

    def test_rejects_wrong_artifact_id_shapes(self):
        for aid in ("result-01234567-89ab-cdef-0123-456789abcdef",
                    "tool-result-01234567-89ab-cdef-0123-456789abcde",
                    "tool-result-012-89ab-cdef-0123-456789abcdef",
                    "tool-result-01234567-89ab-cdef-0123-456789abcdef-extra", AID_OK + "\n"):
            with self.subTest(aid=aid):
                self.assertIsNone(AQ.parse_artifact_uri(uri_for(SID_PLAIN, aid)))

    def test_rejects_session_id_with_slash_space_or_overlong(self):
        """会话 id 带斜杠 / 空格（明文与编码）都过不了正则；长度上限 120（加严一）；行尾锚是严格串尾，尾随换行不算。"""
        for sid in ("sess_a/b", "sess%20a", "sess_a b", "sess_a%20b", "sess_" + "a" * 121, "sess_a\n"):
            with self.subTest(sid=sid):
                self.assertIsNone(AQ.parse_artifact_uri(uri_for(sid)))
        self.assertIsNotNone(AQ.parse_artifact_uri(uri_for("sess_" + "a" * 120)))

    def test_rejects_other_schemes(self):
        for target in ("file:///etc/passwd", "http://sess_a/" + AID_OK, "sess_a/" + AID_OK,
                       "zcode-artifact:", "zcode-artifact:/" + AID_OK):
            with self.subTest(target=target[:32]):
                self.assertIsNone(AQ.parse_artifact_uri(target))
    def test_scheme_prefix_must_match_the_whole_string(self):
        """组件都对、只差 scheme 也不认：前缀是整串比较出来的，不是靠后面的 id 正则兜底
            （上一条的样本 session id 都不合形状，前缀查没了也照样被拒，差分不出来）。"""
        for scheme in ("xcode-artifact://", "code-artifact://", "zcode-artifacts://", "/zcode-artifact://",
                       "zcode-artifact:/", "zcode_artifact://"):
            with self.subTest(scheme=scheme):
                self.assertIsNone(AQ.parse_artifact_uri(scheme + SID_PLAIN + "/" + AID_OK))

    def test_tightening_over_the_host_parser(self):
        """宿主 `parseArtifactUri` 只查两个组件解码后非空；下面每一条都是这里另加的拒绝。其中几条同时被后面的 id
            正则兜住，也各自在这里钉住行为（改正则时不至于悄悄放开）。"""
        for target in (SID_PLAIN + "?x=1/" + AID_OK,                         # 查询串
                       SID_PLAIN + "/" + AID_OK + "#frag",                    # 片段
                       SID_PLAIN + "/" + AID_OK + "?download=1",
                       "user@" + SID_PLAIN + "/" + AID_OK,                    # userinfo
                       SID_PLAIN + ":8080/" + AID_OK,                         # 端口
                       SID_PLAIN + "/" + AID_OK + "/more",                    # 多段路径
                       SID_PLAIN + "/" + AID_OK + "/",
                       SID_PLAIN + "%2f" + AID_OK,                            # 编码出来的斜杠
                       "sess_%zz/" + AID_OK, "sess_%2/" + AID_OK,             # 落单或畸形的 %
                       "sess_" + "a" * 120 + "/" + AID_OK + "%20" * 350,     # 超过 1024 字符
                       "/" + AID_OK, SID_PLAIN + "/",                           # 空组件
                       SID_PLAIN + "\\" + AID_OK):                            # 反斜杠
            with self.subTest(target=target[:48]):
                self.assertIsNone(AQ.parse_artifact_uri(PREFIX + target))

    def test_scheme_is_case_insensitive(self):
        """URL 语法里 scheme 大小写不敏感；组件大小写仍由各自正则管（上一条的大写 aid 照样拒绝）。"""
        for scheme in ("ZCODE-ARTIFACT://", "Zcode-Artifact://"):
            with self.subTest(scheme=scheme):
                self.assertEqual(AQ.parse_artifact_uri(scheme + SID_PLAIN + "/" + AID_OK),
                                 (SID_PLAIN, AID_OK))

    def test_rejects_overlong_uri(self):
        self.assertIsNone(AQ.parse_artifact_uri(uri_for("sess_" + "a" * 1100)))

    def test_rejects_non_string_input(self):
        for value in (None, 123, PREFIX.encode("ascii") + SID_PLAIN.encode("ascii") + b"/" + AID_OK.encode("ascii"),
                      [SID_PLAIN, AID_OK], 3.14):
            with self.subTest(value=type(value).__name__):
                self.assertIsNone(AQ.parse_artifact_uri(value))


class SanitizePathSegmentTests(unittest.TestCase):
    """`sanitize_path_segment` 与宿主规则逐码元等值（分册 §7.2 第 4 步、总纲 §9 加严三的前置）。"""

    CORPUS = ("", "abc", "a/b", "a b", "..", "sess_..", "会话目录", "\U0001D11E", "a\U0001D11Eb",
              "e\u0301", "\x00\x01", "%$_-", "x" * 130, "\U0001F600" * 70, "mix会\U0001D11E话.",
              "surrogate=\ud800", "tab\there", "\u202e", "sess_01234567-89ab-cdef-0123-456789abcdef")

    def test_matches_host_rule_on_adversarial_corpus(self):
        """三方对照：独立参照实现、夹具镜像实现、被测实现逐字相等。"""
        for value in self.CORPUS:
            with self.subTest(value=repr(value)[:24]):
                expected = host_segment_rule(value)
                self.assertEqual(AQ.sanitize_path_segment(value), expected)
                self.assertEqual(FIXTURE.sanitize_path_segment(value), expected)

    def test_truncates_to_120_utf16_code_units(self):
        """截断按 UTF-16 码元计：130 个 ASCII 剩 120；70 个增补平面字符占 140 码元、剩 120 个 `_`；
        BMP 字符占一个码元（`会`*100 不触发截断）；跨边界时增补平面字符按码元切开。"""
        self.assertEqual(AQ.sanitize_path_segment("x" * 130), "x" * 120)
        self.assertEqual(AQ.sanitize_path_segment("\U0001F600" * 70), "_" * 120)
        self.assertEqual(AQ.sanitize_path_segment("会" * 100), "_" * 100)
        truncated = AQ.sanitize_path_segment("a" * 119 + "\U0001F600")
        self.assertEqual(truncated, "a" * 119 + "_")
        self.assertEqual(len(truncated), 120)

    def test_astral_char_occupies_two_units(self):
        """增补平面字符（U+1D11E）是两个码元，各替换一次得两个 `_`。"""
        self.assertEqual(AQ.sanitize_path_segment("\U0001D11E"), "__")
        self.assertEqual(AQ.sanitize_path_segment("a\U0001D11Eb"), "a__b")

    def test_replaces_disallowed_and_keeps_allowed(self):
        self.assertEqual(AQ.sanitize_path_segment("a b/c\\d"), "a_b_c_d")
        self.assertEqual(AQ.sanitize_path_segment("会话"), "__")   # BMP 字符各占一个码元
        self.assertEqual(AQ.sanitize_path_segment(".."), "..")
        self.assertEqual(AQ.sanitize_path_segment("name.tar.gz"), "name.tar.gz")

    def test_empty_becomes_unknown(self):
        """只有空串（截断后为空）才落 `unknown`；全非法字符得到的是全 `_`。"""
        self.assertEqual(AQ.sanitize_path_segment(""), "unknown")
        self.assertEqual(AQ.sanitize_path_segment("///"), "___")


class ResolveArtifactRootTests(unittest.TestCase):
    """artifact 根派生（分册 §7.1）：env → `<home>/.zcode/cli/config.json` 的 storage.dir → `~/.zcode`。

    期望值全部用 `os.path.join` 构造（与实现同一套 os.path 语义），home/env 显式注入，
    不读执行者的真实 HOME；setUp 里再把执行环境可能存在的 `ZCODE_STORAGE_DIR` 抹成空值兜底。
    """

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="zusage-assets-root-")
        self.addCleanup(tmp.cleanup)
        self.base = tmp.name
        self.home = os.path.join(self.base, "home")
        os.makedirs(self.home, exist_ok=True)
        patcher = mock.patch.dict(os.environ, {"ZCODE_STORAGE_DIR": ""}, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)

    def write_config(self, body):
        cfg = os.path.join(self.home, ".zcode", "cli", "config.json")
        os.makedirs(os.path.dirname(cfg), exist_ok=True)
        with open(cfg, "w", encoding="utf-8") as handle:
            handle.write(body)

    def test_env_storage_dir_wins_over_config(self):
        self.write_config(json.dumps({"storage": {"dir": os.path.join(self.base, "cfgstore")}}))
        env = {"ZCODE_STORAGE_DIR": os.path.join(self.base, "envstore")}
        self.assertEqual(AQ.resolve_artifact_root(env, self.home),
                         os.path.join(self.base, "envstore", "cli", "artifacts"))

    def test_env_absolute_without_cli_appends_cli_once(self):
        env = {"ZCODE_STORAGE_DIR": os.path.join(self.base, "store")}
        self.assertEqual(AQ.resolve_artifact_root(env, self.home),
                         os.path.join(self.base, "store", "cli", "artifacts"))

    def test_env_cli_basename_not_doubled(self):
        """存储根 basename 已是 `cli` 时不再重复拼 `cli/cli`（宿主规则）。"""
        env = {"ZCODE_STORAGE_DIR": os.path.join(self.base, "store", "cli")}
        self.assertEqual(AQ.resolve_artifact_root(env, self.home),
                         os.path.join(self.base, "store", "cli", "artifacts"))

    def test_env_relative_value_is_unusable(self):
        """相对路径拿不到宿主 cwd，不解析、不猜：artifact 根不可用（分册 §7.1）。"""
        self.assertIsNone(AQ.resolve_artifact_root({"ZCODE_STORAGE_DIR": "relative/store"}, self.home))

    def test_env_tilde_expands_against_injected_home(self):
        env = {"ZCODE_STORAGE_DIR": "~/store"}
        self.assertEqual(AQ.resolve_artifact_root(env, self.home),
                         os.path.join(self.home, "store", "cli", "artifacts"))

    def test_blank_env_falls_through_to_config(self):
        self.write_config(json.dumps({"storage": {"dir": os.path.join(self.base, "cfgstore")}}))
        self.assertEqual(AQ.resolve_artifact_root({"ZCODE_STORAGE_DIR": "  "}, self.home),
                         os.path.join(self.base, "cfgstore", "cli", "artifacts"))

    def test_config_storage_dir_used_without_env(self):
        self.write_config(json.dumps({"storage": {"dir": os.path.join(self.base, "cfgstore")}}))
        self.assertEqual(AQ.resolve_artifact_root({}, self.home),
                         os.path.join(self.base, "cfgstore", "cli", "artifacts"))

    def test_config_cli_basename_not_doubled(self):
        self.write_config(json.dumps({"storage": {"dir": os.path.join(self.base, "cfgstore2", "cli")}}))
        self.assertEqual(AQ.resolve_artifact_root({}, self.home),
                         os.path.join(self.base, "cfgstore2", "cli", "artifacts"))

    def test_config_tilde_expansion(self):
        self.write_config(json.dumps({"storage": {"dir": "~/custom"}}))
        self.assertEqual(AQ.resolve_artifact_root({}, self.home),
                         os.path.join(self.home, "custom", "cli", "artifacts"))

    def test_config_relative_value_is_unusable(self):
        self.write_config(json.dumps({"storage": {"dir": "rel"}}))
        self.assertIsNone(AQ.resolve_artifact_root({}, self.home))

    def test_default_without_config_is_home_zcode(self):
        self.assertEqual(AQ.resolve_artifact_root({}, self.home),
                         os.path.join(self.home, ".zcode", "cli", "artifacts"))

    def test_corrupt_config_falls_back_to_default(self):
        self.write_config("{broken json")
        self.assertEqual(AQ.resolve_artifact_root({}, self.home),
                         os.path.join(self.home, ".zcode", "cli", "artifacts"))

    def test_config_wrong_shapes_fall_back_to_default(self):
        """storage 不是对象、dir 不是字符串、storage 键缺失、根不是对象：都按缺省处理。"""
        for body in ('{"storage": "dir"}', '{"storage": {"dir": 3}}', '{"other": 1}', '[]', '"str"'):
            with self.subTest(body=body):
                self.write_config(body)
                self.assertEqual(AQ.resolve_artifact_root({}, self.home),
                                 os.path.join(self.home, ".zcode", "cli", "artifacts"))


class ClassifyReferencePathTests(unittest.TestCase):
    """文件引用的路径策略拒绝矩阵（分册 §7.3；总纲 §9 拒绝清单）。纯字符串判断：home 与路径字面量同族。

    setUp 把执行环境可能存在的 `APPDATA` / `LOCALAPPDATA` 隔离掉，Windows 凭据目录规则只对显式注入的 env 生效。
    """

    def setUp(self):
        patcher = mock.patch.dict(os.environ, {"APPDATA": "", "LOCALAPPDATA": ""}, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)

    def classify(self, path, home=HOME_POSIX, env=None):
        return AQ.classify_reference_path(path, home=home, env=env if env is not None else {})

    def test_ok_path_is_normalized_and_returned(self):
        result = self.classify(HOME_POSIX + "/data/notes.txt")
        self.assertEqual(result, {"state": "ok", "path": HOME_POSIX + "/data/notes.txt", "reason": None})

    def test_rejects_relative_unc_and_device_paths(self):
        r"""相对路径、UNC（两种斜杠）、设备命名空间（`\\?\` `\\.\`）→ unsupported，不出规范化路径。"""
        for path, reason in (("docs/readme.md", "relative_path"),
                             ("//server/share/x.txt", "unc_path"),
                             (r"\\server\share\x.txt", "unc_path"),
                             (r"\\?\C:\data\x.txt", "device_path"),
                             (r"\\.\C:\x.txt", "device_path")):
            with self.subTest(path=path):
                result = self.classify(path)
                self.assertEqual(result["state"], "unsupported")
                self.assertEqual(result["reason"], reason)
                self.assertIsNone(result["path"])

    def test_denies_host_data_dir_with_dedicated_reason(self):
        """`~/.zcode` 下除 artifact 解析器以外的全部 → denied/deny_host_data；目录本身也算。"""
        for path in (HOME_POSIX + "/.zcode", HOME_POSIX + "/.zcode/config.json",
                     HOME_POSIX + "/.zcode/cli/config.json"):
            with self.subTest(path=path):
                result = self.classify(path)
                self.assertEqual(result["state"], "denied")
                self.assertEqual(result["reason"], "deny_host_data")
                self.assertIsNone(result["path"])
        # 目录边界：`~/.zcode2` 不是 `~/.zcode`
        result = self.classify(HOME_POSIX + "/.zcode2/x.txt")
        self.assertEqual(result["state"], "ok", result)

    def test_denies_sensitive_dirs_under_home(self):
        """`~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.azure`、`~/.config/gcloud`、`~/.kube`、`~/.docker`：目录本身与子路径都拒。"""
        deny_dirs = (".ssh", ".gnupg", ".aws", ".azure", ".config/gcloud", ".kube", ".docker")
        for deny in deny_dirs:
            for child in ("", "/file.txt"):
                with self.subTest(deny=deny, child=child):
                    result = self.classify(HOME_POSIX + "/" + deny + child)
                    self.assertEqual(result["state"], "denied", result)
                    self.assertEqual(result["reason"], "deny_sensitive_dir")
                    self.assertIsNone(result["path"])
        # 目录边界与不在清单内的相邻目录
        for path in (HOME_POSIX + "/.ssh-x/file.txt", HOME_POSIX + "/.config/other.txt"):
            with self.subTest(path=path):
                self.assertEqual(self.classify(path)["state"], "ok")

    def test_ssh_child_counts_as_dir_deny_not_file_deny(self):
        """`~/.ssh/known_hosts` 文件名本身不在敏感名单里，被拒只能因为目录规则——reason 区分两者。"""
        result = self.classify(HOME_POSIX + "/.ssh/known_hosts")
        self.assertEqual(result["state"], "denied")
        self.assertEqual(result["reason"], "deny_sensitive_dir")

    def test_denies_keychain_and_keyring_dirs(self):
        """操作系统钥匙串与凭据目录：macOS `Library/Keychains`、Linux `.local/share/keyrings`。"""
        for path in (HOME_POSIX + "/Library/Keychains/login.keychain-db",
                     HOME_POSIX + "/.local/share/keyrings/default"):
            with self.subTest(path=path):
                result = self.classify(path)
                self.assertEqual(result["state"], "denied")
                self.assertEqual(result["reason"], "deny_sensitive_dir")

    def test_denies_system_device_dirs_posix(self):
        """`/dev` `/proc` `/sys`：目录本身与子路径都拒；相邻目录名不拒（按目录边界）。"""
        for path in ("/dev", "/dev/null", "/proc", "/proc/self/cmdline", "/sys", "/sys/class"):
            with self.subTest(path=path):
                result = self.classify(path, home=HOME_POSIX)
                self.assertEqual(result["state"], "denied")
                self.assertEqual(result["reason"], "deny_device_dir")
        self.assertEqual(self.classify("/device", home=HOME_POSIX)["state"], "ok")

    def test_denies_sensitive_file_names(self):
        """敏感文件名清单（大小写不敏感）：后缀、前缀、精确名三族。"""
        denied = (HOME_POSIX + "/cert.pem", HOME_POSIX + "/server.key", HOME_POSIX + "/backup.p12",
                  HOME_POSIX + "/bundle.pfx", HOME_POSIX + "/vault.kdbx", HOME_POSIX + "/id_rsa",
                  HOME_POSIX + "/id_rsa_v2", HOME_POSIX + "/id_ed25519_sign", HOME_POSIX + "/id_ecdsa_2",
                  HOME_POSIX + "/.env", HOME_POSIX + "/.env.local", HOME_POSIX + "/.ENV.production",
                  HOME_POSIX + "/.netrc", HOME_POSIX + "/credentials",
                  HOME_POSIX + "/ID_RSA_V2", HOME_POSIX + "/SERVER.KEY")
        for path in denied:
            with self.subTest(path=path):
                result = self.classify(path)
                self.assertEqual(result["state"], "denied", result)
                self.assertEqual(result["reason"], "deny_sensitive_file")
                self.assertIsNone(result["path"])
        # 不在清单内的近邻不拒：`x.pem.txt` 后缀不是 `.pem`；`credentials.json` 不等于 `credentials`
        for path in (HOME_POSIX + "/x.pem.txt", HOME_POSIX + "/credentials.json"):
            with self.subTest(path=path):
                self.assertEqual(self.classify(path)["state"], "ok")

    def test_matching_is_case_insensitive(self):
        """大小写不敏感（失败安全方向）：路径与 home 都按小写比对。"""
        result = self.classify("/TMP/ZU-ASSETS-HOME/.SSH/ID_RSA")
        self.assertEqual(result["state"], "denied")
        self.assertEqual(result["reason"], "deny_sensitive_dir")

    def test_windows_drive_case_and_backslashes(self):
        """Windows：盘符大小写、反斜杠折叠后仍命中 home 规则；ok 结果的规范化路径盘符大写、分隔符为 `/`。"""
        result = self.classify(r"c:\users\w\.ssh\id_rsa", home=HOME_WIN)
        self.assertEqual(result["state"], "denied")
        self.assertEqual(result["reason"], "deny_sensitive_dir")
        result = self.classify(r"C:\data\notes.txt", home=HOME_WIN)
        self.assertEqual(result, {"state": "ok", "path": "C:/data/notes.txt", "reason": None})

    def test_windows_trailing_dots_and_spaces_in_name(self):
        """Windows 会吞掉路径段末尾的点与空格：`.env.` 就是 `.env`，比对前去掉。"""
        result = self.classify("C:/data/.env.", home=HOME_WIN)
        self.assertEqual(result["state"], "denied")
        self.assertEqual(result["reason"], "deny_sensitive_file")
        result = self.classify(r"C:\data\.env . ", home=HOME_WIN)
        self.assertEqual(result["state"], "denied")
        self.assertEqual(result["reason"], "deny_sensitive_file")
        # 非敏感名只去尾点后照常放行
        result = self.classify(r"C:\data\report.docx.", home=HOME_WIN)
        self.assertEqual(result["state"], "ok", result)
        # POSIX 不做这个吞并：尾部空格按字面比对（notes.txt 不在名单内）
        self.assertEqual(self.classify(HOME_POSIX + "/notes.txt ")["state"], "ok")

    def test_windows_trailing_dots_and_spaces_in_every_segment(self):
        r"""Windows 吞的是每一个路径段的末尾，不只是文件名：`.ssh.\known_hosts` 就是 `.ssh\known_hosts`，
        `.zcode.\cli\db\db.sqlite` 就是宿主数据库，凭据目录同理；文件名规则按去掉尾点后的形态比对。"""
        win_env = {"APPDATA": r"C:\Users\w\AppData\Roaming", "LOCALAPPDATA": r"C:\Users\w\AppData\Local"}
        for path, reason in (
                (r"C:\Users\w\.ssh.\known_hosts", "deny_sensitive_dir"),
                (r"C:\Users\w\.zcode. \cli\db\db.sqlite", "deny_host_data"),
                (r"C:\Users\w\.AWS \config", "deny_sensitive_dir"),
                (r"C:\Users\w\.config.\gcloud \credentials.db", "deny_sensitive_dir"),
                (r"C:\Users\w\AppData\Roaming.\Microsoft\Credentials\blob", "deny_sensitive_dir"),
                (r"C:\data\server.pem.", "deny_sensitive_file"),
                (r"C:\data\id_ed25519 ..", "deny_sensitive_file"),
                (r"C:\data\credentials  ", "deny_sensitive_file"),
                (r"C:\data\.netrc.", "deny_sensitive_file")):
            with self.subTest(path=path):
                result = self.classify(path, home=HOME_WIN, env=win_env)
                self.assertEqual(result["state"], "denied", result)
                self.assertEqual(result["reason"], reason)
                self.assertIsNone(result["path"])
        # home 与凭据目录自己的比对键同样归一
        self.assertEqual(self.classify(r"C:\Users\w\.ssh\id_rsa", home=r"C:\Users\w. ")["reason"],
                         "deny_sensitive_dir")
        dotted_env = {"APPDATA": r"C:\Users\w\AppData\Roaming. ", "LOCALAPPDATA": ""}
        self.assertEqual(self.classify(r"C:\Users\w\AppData\Roaming\Microsoft\Protect\guid",
                                       home=HOME_WIN, env=dotted_env)["reason"], "deny_sensitive_dir")
        # 归一只用于比对，不扩大拒绝：名字真的不同的近邻照常放行
        # POSIX 上尾点与尾空格是文件名的一部分：`server.pem.`、`credentials `、`.ssh. ` 都不是清单里的名字
        # （`id_rsa.` 不行——前缀规则 `id_rsa*` 本来就命中）
        for path in ("/data/server.pem.", "/data/credentials ", HOME_POSIX + "/.ssh. /x"):
            with self.subTest(path=path):
                self.assertEqual(self.classify(path)["state"], "ok")
        for path in (r"C:\data\server.pem.txt", r"C:\Users\w\.ssh-x\known_hosts", r"C:\Users\w\.zcode-backup\x"):
            with self.subTest(path=path):
                self.assertEqual(self.classify(path, home=HOME_WIN, env=win_env)["state"], "ok")

    def test_windows_rejects_alternate_data_stream_paths(self):
        """盘符之后还带冒号只会是备用数据流（`notes.txt:hidden`、`key.pem::$DATA`）：读到的是流，不是那个文件，
            一律 unsupported/invalid_path，不进拒绝清单比对。盘符自己的冒号不算；POSIX 的冒号是普通文件名字符。"""
        for path in (r"C:\data\notes.txt:hidden", r"C:\data\key.pem::$DATA", r"C:\data\.env:stream",
                     r"C:\data\dir:x\notes.txt"):
            with self.subTest(path=path):
                self.assertEqual(self.classify(path, home=HOME_WIN),
                                 {"state": "unsupported", "path": None, "reason": "invalid_path"})
        self.assertEqual(self.classify(r"C:\data\notes.txt", home=HOME_WIN)["state"], "ok")
        self.assertEqual(self.classify("/data/notes.txt:stream")["state"], "ok")

    def test_dotdot_normalization_lands_in_deny_dir(self):
        """`..` 规范化后落在拒绝目录内即拒：穿越不能把敏感目录洗白。"""
        for path, reason in ((HOME_POSIX + "/sub/../.ssh/id_rsa", "deny_sensitive_dir"),
                             (HOME_POSIX + "/other/../.zcode/config.json", "deny_host_data"),
                             (r"C:\Users\w\data\..\.ssh\config", "deny_sensitive_dir")):
            with self.subTest(path=path):
                result = self.classify(path, home=HOME_WIN if path.startswith("C:") else HOME_POSIX)
                self.assertEqual(result["state"], "denied")
                self.assertEqual(result["reason"], reason)

    def test_cross_family_paths(self):
        """home 与路径不同族：POSIX 宿主上的 Windows 路径没有任何解释能让它落到真实文件，unsupported / cross_family_path；
            Windows 宿主上不带盘符的根相对路径按 home 所在盘符理解——省掉盘符不能绕过拒绝清单（否则
            `/users/w/.zcode/cli/db.sqlite` 在 Windows 上就是宿主数据库）；文件名规则与族无关。"""
        for path in (r"C:\data\notes.txt", r"C:\Users\v\.zcode\cli\db.sqlite", r"c:\users\v\cert.pem"):
            with self.subTest(path=path):
                self.assertEqual(self.classify(path, home=HOME_POSIX),
                                 {"state": "unsupported", "path": None, "reason": "cross_family_path"})
        win_env = {"APPDATA": r"C:\Users\w\AppData\Roaming", "LOCALAPPDATA": ""}
        for path, reason in (("/users/w/.ssh/known_hosts", "deny_sensitive_dir"),
                             ("/users/w/.zcode/cli/db.sqlite", "deny_host_data"),
                             ("/USERS/W/.Azure/config.json", "deny_sensitive_dir"),
                             ("/users/w/appdata/Roaming./Microsoft/Credentials/blob", "deny_sensitive_dir")):
            with self.subTest(path=path):
                result = self.classify(path, home=HOME_WIN, env=win_env)
                self.assertEqual((result["state"], result["reason"]), ("denied", reason), result)
                self.assertIsNone(result["path"])
        # 不在清单里的根相对路径与带盘符的路径同样处理；文件名规则照旧
        self.assertEqual(self.classify("/data/cert.pem", home=HOME_WIN)["reason"], "deny_sensitive_file")
        for stream in ("/data/notes.txt:hidden", "/a:b/notes.txt", "/:x"):
            with self.subTest(path=stream):
                self.assertEqual(self.classify(stream, home=HOME_WIN),
                                 {"state": "unsupported", "path": None, "reason": "invalid_path"})
        self.assertEqual(self.classify(HOME_POSIX + "/data/notes.txt", home=HOME_WIN)["state"], "ok")

    def test_windows_credential_dirs_only_from_injected_env(self):
        """Windows 凭据目录按 APPDATA / LOCALAPPDATA 派生：env 给出才拒，不给不猜。"""
        win_env = {"APPDATA": r"C:\Users\x\AppData\Roaming", "LOCALAPPDATA": r"C:\Users\x\AppData\Local"}
        for path, env, denied in (
                (r"C:\Users\x\AppData\Roaming\Microsoft\Credentials\blob", win_env, True),
                (r"C:\Users\x\AppData\Local\Microsoft\Protect\guid", win_env, True),
                (r"C:\Users\x\AppData\Roaming\Microsoft\Credentials\blob", {}, False)):
            with self.subTest(path=path, denied=denied):
                result = self.classify(path, home=HOME_WIN, env=env)
                if denied:
                    self.assertEqual(result["state"], "denied")
                    self.assertEqual(result["reason"], "deny_sensitive_dir")
                else:
                    self.assertEqual(result["state"], "ok", result)

    def test_default_home_is_usable_without_being_passed_in(self):
        """真实入口不显式传 home：缺省 home 必须能用（曾因是 PosixPath 而抛 AttributeError）。
        这里只验「不崩、形态对」——缺省 home 是执行者的真实 HOME，不断言具体值，也不读它下面的任何文件。"""
        for path in (HOME_POSIX + "/data/notes.txt", HOME_POSIX + "/cert.pem"):
            with self.subTest(path=path):
                result = AQ.classify_reference_path(path)
                self.assertIn(result["state"], ("ok", "denied"))
        # 与执行者真实 home 不同族的路径：POSIX 宿主上失败关闭，Windows 宿主上按根相对路径处理
        cross = AQ.classify_reference_path(r"C:\data\notes.txt")
        posix_host = AQ._path_form(str(Path.home())) == "posix"
        self.assertEqual(cross["state"], "unsupported" if posix_host else "ok", cross)
        self.assertEqual(AQ.classify_reference_path(HOME_POSIX + "/cert.pem")["reason"], "deny_sensitive_file")

    def test_invalid_inputs_are_unsupported(self):
        """NUL、超长（>4096）、空串、非字符串：unsupported/invalid_path，不出路径。"""
        for path in ("", HOME_POSIX + "/a\x00b.txt", "/x" * 3000, None, 7):
            with self.subTest(path=repr(path)[:24]):
                result = self.classify(path)
                self.assertEqual(result["state"], "unsupported")
                self.assertEqual(result["reason"], "invalid_path")
                self.assertIsNone(result["path"])


class MimeAndTypeTests(unittest.TestCase):
    """声明 mime 归一与九类互斥类型（分册 §7.4、§5.8）。"""

    def test_normalize_mime_canonicalizes(self):
        cases = (("IMAGE/PNG", "image/png"),
                 ("  Application/JSON ", "application/json"),
                 ("text/plain; charset=utf-8", "text/plain"),
                 ("text/plain;charset=x;y", "text/plain"),
                 ("image/*", "image/*"),
                 ("a/" + "b" * 126, "a/" + "b" * 126))   # 恰好 128 字符的合法形状
        for raw, expected in cases:
            with self.subTest(raw=raw[:24]):
                self.assertEqual(AQ.normalize_mime(raw), expected)

    def test_normalize_mime_rejects_bad_shapes(self):
        """非字符串、空、超 128、无斜杠、斜杠开头、多段、含空格：按缺失处理返回 None。"""
        for raw in (None, 5, "", "noslash", "/lead", "a/b/c", "not a mime", "a" * 129, "IMAGE/"):
            with self.subTest(raw=repr(raw)[:24]):
                self.assertIsNone(AQ.normalize_mime(raw))

    def test_nine_types_are_all_reachable(self):
        """九类互斥且各有代表；全部输出都在 `ASSET_TYPES` 枚举内（矩阵里不可能漏出第九类之外的值）。"""
        representatives = (("image/png", None), ("application/pdf", None), ("text/csv", None),
                           ("application/zip", None), ("application/json", None), ("video/mp4", None),
                           ("text/html", None), ("application/vnd.ms-powerpoint", None), (None, None))
        seen = set()
        for mime, name in representatives:
            kind = AQ.asset_type_for(mime, name)
            self.assertIn(kind, AQ.ASSET_TYPES)
            seen.add(kind)
        self.assertEqual(seen, set(AQ.ASSET_TYPES))

    def test_mime_takes_precedence_over_extension(self):
        self.assertEqual(AQ.asset_type_for("image/png", "script.py"), "image")
        self.assertEqual(AQ.asset_type_for("application/xhtml+xml", "script.py"), "web")
        self.assertEqual(AQ.asset_type_for("application/pdf", "archive.zip"), "document")

    def test_generic_mime_defers_to_extension(self):
        """泛型 mime（text/plain、application/octet-stream、缺失/形状不对）先看扩展名。"""
        self.assertEqual(AQ.asset_type_for("text/plain", "script.py"), "code")
        self.assertEqual(AQ.asset_type_for("text/plain", "notes.txt"), "document")
        self.assertEqual(AQ.asset_type_for("application/octet-stream", "archive.zip"), "archive")
        self.assertEqual(AQ.asset_type_for("application/octet-stream", "deck.pptx"), "presentation")
        self.assertEqual(AQ.asset_type_for("application/octet-stream", "sheet.xlsx"), "spreadsheet")
        self.assertEqual(AQ.asset_type_for("not-a-mime", "script.py"), "code")
        self.assertEqual(AQ.asset_type_for("text/plain", None), "document")

    def test_declared_mime_must_agree_with_the_magic_family(self):
        """声明与魔数相容性（分册 §7.4）：声明缺失、泛型或魔数认不出时不算矛盾；认得出时两边的族必须对得上——
            声明是图片而魔数不是图片、任一边是 PDF 而另一边不是、声明是文本而魔数是 ZIP，都是矛盾。"""
        compatible = ((None, "application/pdf"), ("image/png", None), ("application/octet-stream", "application/pdf"),
                      ("image/*", "application/zip"), ("image/png", "image/jpeg"), ("text/plain", None),
                      ("text/plain", "text/plain"), ("application/zip", "application/zip"),
                      ("application/json", "application/json"))
        incompatible = (("image/png", "application/pdf"), ("image/jpeg", "application/zip"),
                        ("application/pdf", "image/png"), ("application/pdf", "application/zip"),
                        ("application/zip", "application/pdf"), ("text/plain", "application/zip"),
                        ("text/csv", "application/pdf"))
        for declared, magic in compatible:
            with self.subTest(declared=declared, magic=magic):
                self.assertTrue(AQ._mime_compatible(declared, magic))
        for declared, magic in incompatible:
            with self.subTest(declared=declared, magic=magic):
                self.assertFalse(AQ._mime_compatible(declared, magic))
        pdf = b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"
        self.assertEqual(AQ._content_outcome(pdf, "image/png", "metadata"),
                         {"state": "unsupported_mime", "reason": "mime_mismatch"})
        self.assertEqual(AQ._content_outcome(b"PK\x03\x04" + b"\x00" * 26, "text/plain", "text"),
                         {"state": "unsupported_mime", "reason": "mime_mismatch"})

    def test_office_and_archive_mime_families(self):
        for mime, kind in (("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "spreadsheet"),
                           ("application/vnd.openxmlformats-officedocument.presentationml.presentation", "presentation"),
                           ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document"),
                           ("application/vnd.ms-excel", "spreadsheet"),
                           ("application/msword", "document"),
                           ("application/gzip", "archive"), ("application/x-tar", "archive"),
                           ("application/x-7z-compressed", "archive"), ("application/vnd.rar", "archive"),
                           ("application/x-bzip2", "archive"), ("application/x-xz", "archive"),
                           ("application/rtf", "document"), ("text/markdown", "document")):
            with self.subTest(mime=mime):
                self.assertEqual(AQ.asset_type_for(mime, None), kind)

    def test_extension_fallback_table(self):
        for name, kind in (("page.html", "web"), ("doc.pdf", "document"), ("REPORT.PDF", "document"),
                           ("main.go", "code"), ("note.md", "document"), ("deck.key", "presentation"),
                           ("tbl.numbers", "spreadsheet"), ("doc.pages", "document"),
                           ("notes.txt", "document"), ("site.scss", "code"), ("sheet.csv", "spreadsheet")):
            with self.subTest(name=name):
                self.assertEqual(AQ.asset_type_for(None, name), kind)

    def test_unrecognized_falls_back_to_other(self):
        """没有 mime 也没有可识别扩展名：`other` 兜底（audio/video 只有 mime 表，扩展名不猜）。"""
        self.assertEqual(AQ.asset_type_for(None, None), "other")
        self.assertEqual(AQ.asset_type_for("application/octet-stream", "blob.bin"), "other")
        self.assertEqual(AQ.asset_type_for(None, "song.mp3"), "other")
        self.assertEqual(AQ.asset_type_for(None, "noext"), "other")
        self.assertEqual(AQ.asset_type_for("image/svg+xml", None), "image")


class SafeDisplayNameTests(unittest.TestCase):
    """页面可见名称的安全化（分册 §5.8）。"""

    def test_strips_path_components(self):
        """`filename` / `url` 只取 basename，斜杠两种 flavours 都剥。"""
        self.assertEqual(AQ.safe_display_name("../../etc/passwd", "image", "abcdefghij"), "passwd")
        self.assertEqual(AQ.safe_display_name("a\\b\\c.png", "image", "abcdefghij"), "c.png")
        self.assertEqual(AQ.safe_display_name("/x/y/会话 图.png", "image", "abcdefghij"), "会话 图.png")

    def test_removes_format_chars_and_folds_control_chars(self):
        """格式字符（Cf，含 RTL 覆盖符 U+202E）直接删除；控制字符（Cc、DEL）折成空格并收拢。"""
        cleaned = AQ.safe_display_name("photo\u202egnp.exe", "image", "abcdefghij")
        self.assertEqual(cleaned, "photognp.exe")
        self.assertNotIn("\u202e", cleaned)
        self.assertEqual(AQ.safe_display_name("a\nb\tc.png", "image", "abcdefghij"), "a b c.png")
        self.assertEqual(AQ.safe_display_name("a\x7fb.png", "image", "abcdefghij"), "a b.png")

    def test_truncates_to_255_and_trims(self):
        self.assertEqual(AQ.safe_display_name("x" * 300, "image", "abcdefghij"), "x" * 255)
        self.assertEqual(AQ.safe_display_name("  spaced  .png  ", "image", "abcdefghij"), "spaced .png")

    def test_fallback_for_missing_or_degenerate_names(self):
        """缺失 / 空串 / `.` / `..` 都落占位名：`<前缀>-<part id 末 8 位>[.<按 mime 推的扩展名>]`。"""
        for raw in (None, "", ".", ".."):
            with self.subTest(raw=repr(raw)):
                self.assertEqual(AQ.safe_display_name(raw, "image", "part-1234567890", "image/png"),
                                 "image-34567890.png")
        self.assertEqual(AQ.safe_display_name(None, "file", None, None), "file-0")
        self.assertEqual(AQ.safe_display_name("", "file", "a-b/../../c.d", None), "file-abcd")
        self.assertEqual(AQ.safe_display_name(None, "image", "p1", "image/gif"), "image-p1.gif")
        # mime 推不出扩展名（svg+xml 不在按 mime 推表里）：占位名不带扩展名
        self.assertEqual(AQ.safe_display_name(None, "image", "part-1234567890", "image/svg+xml"),
                         "image-34567890")


class MagicDimensionsAndDataUrlHeaderTests(unittest.TestCase):
    """魔数、图片尺寸与 data-URL 头部解析（分册 §7.4、§7.2 第 8 步；总纲 §9 像素预算的前置）。"""

    def test_sniff_recognizes_declared_magic_families(self):
        for head, mime in ((b"\x89PNG\r\n\x1a\n" + b"\x00" * 16, "image/png"),
                           (b"\xff\xd8\xff\xe0JFIF", "image/jpeg"),
                           (b"GIF87a", "image/gif"), (b"GIF89a", "image/gif"),
                           (b"RIFF\x24\x00\x00\x00WEBP", "image/webp"),
                           (b"%PDF-1.7", "application/pdf"), (b"PK\x03\x04rest", "application/zip")):
            with self.subTest(mime=mime):
                self.assertEqual(AQ.sniff_mime(head), mime)

    def test_zip_magic_is_only_pk0304_per_spec(self):
        """【当前红：模块缺陷，按规格写、不迁就实现】分册 §7.4：「魔数：…… ZIP（`PK\\x03\\x04`）。
        其余认不出。」空归档（PK\\x05\\x06）与分卷标记（PK\\x07\\x08）不在枚举内；夹具镜像
        `session_assets_fixture.sniff_magic` 同样只认 `PK\\x03\\x04`。当前实现把两个变体也认成
        application/zip，属超出分册枚举的放宽（方向良性：只影响类型归类，不涉内容发送）。修复方式
        二选一：实现删掉两个变体，或修订分册把枚举写全——修订分册时本用例同步改期望。"""
        self.assertIsNone(AQ.sniff_mime(b"PK\x05\x06"))
        self.assertIsNone(AQ.sniff_mime(b"PK\x07\x08"))

    def test_sniff_rejects_unknown_and_truncated_heads(self):
        for head in (b"", b"\x89PNG", b"\xff\xd8", b"BMxxx", b"<svg xmlns", b"#!/bin/sh",
                     b"RIFF\x00\x00\x00\x00WAVE"):
            with self.subTest(head=head[:12]):
                self.assertIsNone(AQ.sniff_mime(head))

    def test_png_dimensions(self):
        png = FIXTURE.tiny_png(8, 6)
        self.assertEqual(AQ.image_dimensions(png), (8, 6))
        self.assertIsNone(AQ.image_dimensions(png[:20]))          # 截断的 IHDR
        corrupted = png[:12] + b"XXXX" + png[16:]                  # 首块不是 IHDR（不手写 asar 头部切片，CV-76）
        self.assertIsNone(AQ.image_dimensions(corrupted))

    def test_jpeg_dimensions_sof_variants(self):
        """SOF0（夹具的最小合法 JPEG）、SOF2 渐进式、DHT 段先行都不误读；无 SOF / 截断返回 None。"""
        self.assertEqual(AQ.image_dimensions(FIXTURE.tiny_jpeg()), (1, 1))
        sof2 = b"\xff\xd8\xff\xc2\x00\x0b\x08\x00\x02\x00\x03\x02\x01\x00"     # 高 2 宽 3
        self.assertEqual(AQ.image_dimensions(sof2), (3, 2))
        dht_first = (b"\xff\xd8" + b"\xff\xc4\x00\x08\x00\x01\x02\x03\x04\x05"   # DHT（0xC4 不是 SOF）
                     + b"\xff\xc0\x00\x0b\x08\x00\x05\x00\x07\x01\x03\x00")       # SOF0：高 5 宽 7
        self.assertEqual(AQ.image_dimensions(dht_first), (7, 5))
        no_sof = b"\xff\xd8" + b"\xff\xe0\x00\x05JFIF\x00" + b"\xff\xda\x00\x02\x00\x00"
        self.assertIsNone(AQ.image_dimensions(no_sof))
        self.assertIsNone(AQ.image_dimensions(b"\xff\xd8\xff"))

    def test_gif_dimensions_width_first(self):
        """逻辑屏幕描述宽在前、小端：最容易读反，用不相等的宽高钉死次序。"""
        self.assertEqual(AQ.image_dimensions(b"GIF89a" + struct.pack("<HHBBB", 7, 3, 0x80, 0, 0)), (7, 3))
        self.assertEqual(AQ.image_dimensions(b"GIF87a" + struct.pack("<HH", 0x1234, 0x5678)), (0x1234, 0x5678))
        self.assertIsNone(AQ.image_dimensions(b"GIF89a\x07"))

    def test_webp_dimensions_three_subformats(self):
        vp8 = (b"RIFF\x24\x00\x00\x00WEBPVP8 \x10\x00\x00\x00\xa0\xff\xf7\x9d\x01\x2a"
               + struct.pack("<HH", 320, 240))
        self.assertEqual(AQ.image_dimensions(vp8), (320, 240))
        vp8l = (b"RIFF\x10\x00\x00\x00WEBPVP8L\x04\x00\x00\x00\x2f"
                + struct.pack("<I", (199 - 1) | ((3 - 1) << 14)))
        self.assertEqual(AQ.image_dimensions(vp8l), (199, 3))
        vp8x = (b"RIFF\x14\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00\x10\x00\x00\x00"
                + bytes([0xE7, 0x03, 0x00]) + bytes([0x8F, 0x01, 0x00]))
        self.assertEqual(AQ.image_dimensions(vp8x), (1000, 400))
        self.assertIsNone(AQ.image_dimensions(b"RIFF\x00\x00\x00\x00WAVE"))
        self.assertIsNone(AQ.image_dimensions(b"RIFF\x00\x00\x00\x00WEBPVP8 "))

    def test_parse_data_url_header_accepts_valid_heads(self):
        self.assertEqual(AQ.parse_data_url_header(b"data:image/png;base64,AAAA"), ("image/png", 22))
        self.assertEqual(AQ.parse_data_url_header(b"data:;base64,AAAA"), (None, 13))
        self.assertEqual(AQ.parse_data_url_header(b"DATA:IMAGE/PNG;BASE64,AAAA"), ("image/png", 22))
        self.assertEqual(AQ.parse_data_url_header(b"data:image/png;charset=utf-8;base64,AAAA"),
                         ("image/png", 36))

    def test_parse_data_url_header_rejects_non_base64_shapes(self):
        for head in (b"data:image/png,AAAA", b"no comma here", b"data:image/png;base64", b"",
                     b"text/plain;base64,AAAA"):
            with self.subTest(head=head[:24]):
                self.assertIsNone(AQ.parse_data_url_header(head))


class ResolveArtifactEntryTests(unittest.TestCase):
    """目录枚举 + 恰好一个命中 + 必须普通文件（分册 §7.2 第 4～5 步、§5.7 artifact 行）。"""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="zusage-assets-entry-")
        self.addCleanup(tmp.cleanup)
        self.fx = FIXTURE.build_default(tmp.name)
        self.addCleanup(FIXTURE.tear_down, self.fx)
        self.root = str(self.fx.artifacts_dir)

    def resolve_uri(self, label):
        session_id, artifact_id = AQ.parse_artifact_uri(self.fx.uris[label])
        return AQ.resolve_artifact_entry(self.root, session_id, artifact_id)

    def test_available_entry_resolves_to_regular_file(self):
        result = self.resolve_uri("paste-a")
        self.assertEqual(result["state"], "available")
        self.assertIsNone(result["reason"])
        self.assertTrue(str(result["path"]).startswith(self.root + os.sep), result["path"])
        self.assertTrue(os.path.isfile(result["path"]))

    def test_zero_hits_is_missing(self):
        """URI 合法但目录里没有条目：missing/artifact_missing，不出路径。"""
        result = self.resolve_uri("gone")
        self.assertEqual(result, {"state": "missing", "reason": "artifact_missing", "path": None})

    def test_missing_session_directory_is_missing(self):
        """会话目录不存在（该会话从未落过 artifact）与整个根不存在都归 missing。"""
        sid = self.fx.sessions["alpha-no-usage"]
        self.assertEqual(AQ.resolve_artifact_entry(self.root, sid, AID_OK),
                         {"state": "missing", "reason": "artifact_missing", "path": None})
        result = AQ.resolve_artifact_entry(os.path.join(self.root, "no-such-root"), sid, AID_OK)
        self.assertEqual(result["state"], "missing")
        self.assertEqual(result["reason"], "artifact_missing")

    def test_invalid_ids_short_circuit_as_invalid_uri(self):
        """两个 id 不合法直接 unsupported/invalid_uri（分册 §7.2 第 1～3 步在此复检）。"""
        for session_id, artifact_id in ((SID_PLAIN + "/..", AID_OK), ("sess_a b", AID_OK), (SID_PLAIN + "\n", AID_OK),
                                        (SID_PLAIN, AID_OK + "\n"), (SID_PLAIN, AID_UPPER), (None, AID_OK), (SID_PLAIN, 3)):
            with self.subTest(session=repr(session_id), artifact=repr(artifact_id)):
                result = AQ.resolve_artifact_entry(self.root, session_id, artifact_id)
                self.assertEqual(result["state"], "unsupported")
                self.assertEqual(result["reason"], "invalid_uri")
                self.assertIsNone(result["path"])

    def test_missing_or_empty_root_is_unsupported(self):
        for root in (None, ""):
            with self.subTest(root=repr(root)):
                result = AQ.resolve_artifact_entry(root, SID_PLAIN, AID_OK)
                self.assertEqual(result["state"], "unsupported")
                self.assertEqual(result["reason"], "no_artifact_root")

    def test_duplicate_entries_are_ambiguous(self):
        """硬链接造出两个同名命中：unsupported/ambiguous_entry（加严三：宿主取第一个命中，这里拒绝）。"""
        if not self.fx.caps["hardlink"]:
            self.skipTest("此平台文件系统不支持硬链接，多命中负例缺席（fx.caps.hardlink=False）")
        result = self.resolve_uri("dup-entry")
        self.assertEqual(result["state"], "unsupported")
        self.assertEqual(result["reason"], "ambiguous_entry")
        self.assertIsNone(result["path"])

    def test_symlink_entry_is_not_regular(self):
        """条目是指向目录外的符号链接：unsupported/not_regular_file（加严四）。"""
        if not self.fx.caps["symlink"]:
            self.skipTest("此平台不允许创建符号链接，符号链接负例缺席（fx.caps.symlink=False）")
        result = self.resolve_uri("link-out")
        self.assertEqual(result["state"], "unsupported")
        self.assertEqual(result["reason"], "not_regular_file")
        self.assertIsNone(result["path"])

    def test_directory_entry_is_not_regular(self):
        segment = FIXTURE.sanitize_path_segment(self.fx.sessions["alpha-main"])
        os.makedirs(os.path.join(self.root, segment, AID_OK))
        result = AQ.resolve_artifact_entry(self.root, self.fx.sessions["alpha-main"], AID_OK)
        self.assertEqual(result["state"], "unsupported")
        self.assertEqual(result["reason"], "not_regular_file")

    def test_session_dir_being_a_file_is_missing(self):
        alt_root = os.path.join(str(self.fx.root), "altroot")
        os.makedirs(alt_root)
        segment = FIXTURE.sanitize_path_segment(self.fx.sessions["alpha-main"])
        with open(os.path.join(alt_root, segment), "wb") as handle:
            handle.write(b"not a directory")
        result = AQ.resolve_artifact_entry(alt_root, self.fx.sessions["alpha-main"], AID_OK)
        self.assertEqual(result["state"], "missing")
        self.assertEqual(result["reason"], "artifact_missing")

    def test_sanitized_segment_stays_a_single_component(self):
        """`sess_..` 是合法会话 id、清洗后仍是单组件字面目录名：能命中就证明没有借它穿越。"""
        segment = FIXTURE.sanitize_path_segment("sess_..")
        self.assertEqual(segment, "sess_..")
        directory = os.path.join(self.root, segment)
        os.makedirs(directory)
        if segment not in os.listdir(self.root):
            # 按实际建出来的目录名判断能不能继续（不按平台猜）：Windows 的 Win32 路径规范化会吃掉末尾组件的
            # 尾部点号，`sess_..` 实际建成 `sess_`，再往里写文件直接找不到——这个字面目录在这种平台上造不出来
            self.skipTest("此平台建不出字面目录 `sess_..`（末尾组件的尾部点号被路径规范化吃掉），命中用例缺席")
        with open(os.path.join(directory, AID_OK), "wb") as handle:
            handle.write(b"data:image/png;base64,AAAA")
        result = AQ.resolve_artifact_entry(self.root, "sess_..", AID_OK)
        self.assertEqual(result["state"], "available", result)
        self.assertEqual(os.path.dirname(result["path"]), directory)


class OpenRegularFileAndContainerTests(unittest.TestCase):
    """安全打开与容器解码（分册 §7.2 第 7～8 步、§9 预算）。拿到 fd 的用例一律 `os.close`。"""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="zusage-assets-open-")
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.fx = FIXTURE.build_default(tmp.name)
        self.addCleanup(FIXTURE.tear_down, self.fx)
        self.root = str(self.fx.artifacts_dir)

    def artifact_entry(self, label="paste-a"):
        session_id, artifact_id = AQ.parse_artifact_uri(self.fx.uris[label])
        result = AQ.resolve_artifact_entry(self.root, session_id, artifact_id)
        self.assertEqual(result["state"], "available", result)
        return result["path"]

    def write_bytes(self, name, data):
        path = self.base / name
        path.write_bytes(data)
        return str(path)

    def container_bytes(self, payload, mime=b"image/png"):
        return b"data:" + mime + b";base64," + base64.b64encode(payload)

    # —— open_regular_file ——

    def test_open_regular_file_returns_fd_and_stat(self):
        path = self.artifact_entry()
        fd, after = AQ.open_regular_file(path, root=self.root)
        try:
            self.assertGreaterEqual(fd, 0)
            self.assertTrue(stat.S_ISREG(after.st_mode))
            self.assertEqual((after.st_ino, after.st_dev),
                             (os.lstat(path).st_ino, os.lstat(path).st_dev))
        finally:
            os.close(fd)

    def test_open_rejects_symlink(self):
        target = self.write_bytes("sym-target.txt", b"payload")
        link = str(self.base / "sym-link.txt")
        try:
            os.symlink(target, link)
        except (OSError, NotImplementedError, AttributeError):
            self.skipTest("此平台不允许创建符号链接（无特权 Windows 常见）")
        assert_error(self, lambda: AQ.open_regular_file(link, root=self.root),
                     "unsupported", "not_regular_file")

    def test_open_rejects_directory(self):
        directory = self.base / "a-directory"
        directory.mkdir()
        assert_error(self, lambda: AQ.open_regular_file(str(directory), root=self.root),
                     "unsupported", "not_regular_file")

    def test_open_rejects_fifo(self):
        if not hasattr(os, "mkfifo"):
            self.skipTest("此平台没有 os.mkfifo（POSIX 专属负例）")
        fifo = str(self.base / "a-fifo")
        os.mkfifo(fifo)
        assert_error(self, lambda: AQ.open_regular_file(fifo, root=self.root),
                     "unsupported", "not_regular_file")

    def test_open_rejects_swapped_inode(self):
        """枚举后、打开前条目被换成别的文件：`expect` 的 inode 对不上即 unavailable/changed。"""
        first = self.base / "f1.txt"
        second = self.base / "f2.txt"
        first.write_bytes(b"one")
        second.write_bytes(b"two")
        seen = os.lstat(str(first))
        os.replace(str(second), str(first))
        assert_error(self, lambda: AQ.open_regular_file(str(first), root=self.root, expect=seen),
                     "unavailable", "changed")

    def swap_at_open(self, target, swap):
        """在模块调用 `os.open` 打开 `target` 的那一刻执行 `swap`（检查与打开之间的窗口），其余打开照常；
        记下这次打开拿到的 fd，供「被拒绝的 fd 必须被关闭」的断言用。"""
        real_open = os.open
        attempts, opened = [], []

        def swapping_open(file, flags, *rest):
            if os.fspath(file) == os.fspath(target):
                swap()
                attempts.append(file)
                fd = real_open(file, flags, *rest)
                opened.append(fd)
                return fd
            return real_open(file, flags, *rest)

        patcher = mock.patch.object(os, "open", swapping_open)
        return attempts, opened, patcher

    def test_open_rejects_file_swapped_between_check_and_open(self):
        """lstat 之后、打开之前条目被换成别的文件：打开后 fstat 的 inode 对不上即 unavailable/changed，
        不把换进来的文件的 fd 交出去（没传 `expect` 也一样——比对的是模块自己 lstat 到的那一个），fd 关掉。"""
        target = Path(self.root) / "swapped.txt"
        target.write_bytes(b"first")
        other = Path(self.root) / "other.txt"
        other.write_bytes(b"other")
        attempts, opened, patcher = self.swap_at_open(target, lambda: os.replace(str(other), str(target)))
        with patcher, mock.patch.object(os, "close", wraps=os.close) as closes:
            assert_error(self, lambda: AQ.open_regular_file(str(target), root=self.root), "unavailable", "changed")
        self.assertEqual(len(attempts), 1, "窗口确实走到了打开这一步")
        self.assertEqual(closes.call_count, 1, "被拒绝的 fd 必须被关闭且只关一次")
        self.assertEqual([call.args[0] for call in closes.call_args_list], opened)

    def test_open_does_not_follow_a_symlink_swapped_in_at_open(self):
        """同一窗口里换进一个指向根外的符号链接：带 O_NOFOLLOW 的平台 open 本身就失败（ELOOP →
        unsupported/not_regular_file），不跟随到根外；没有 O_NOFOLLOW 的平台由打开后的 inode 与真实路径核对兜住，
        结论同样是拒绝。"""
        if not self.fx.caps["symlink"]:
            self.skipTest("此平台不允许创建符号链接（fx.caps.symlink=False）")
        outside = self.base / "swap-outside.txt"
        outside.write_bytes(b"outside")
        target = Path(self.root) / "swap-target.txt"
        target.write_bytes(b"inside")
        link = self.base / "swap-link.txt"
        os.symlink(str(outside), str(link))
        attempts, opened, patcher = self.swap_at_open(target, lambda: os.replace(str(link), str(target)))
        expected = (("unsupported", "not_regular_file") if getattr(os, "O_NOFOLLOW", 0)
                    else ("unavailable", "changed"))
        with patcher, mock.patch.object(os, "close", wraps=os.close) as closes:
            assert_error(self, lambda: AQ.open_regular_file(str(target), root=self.root), *expected)
        self.assertEqual(len(attempts), 1, "窗口确实走到了打开这一步")
        # 打开成功过的 fd（没有 O_NOFOLLOW 的平台）必须被关闭；open 自己就失败的平台没有 fd 可关
        self.assertEqual([call.args[0] for call in closes.call_args_list], opened)
        self.assertEqual(target.read_bytes(), b"outside", "条目此时已是符号链接（换进来的那个）")

    def test_open_rechecks_the_real_path_after_opening(self):
        """打开之后、交出 fd 之前再核对一次真实路径：这期间条目被换成指向根外的符号链接即 denied/outside_root。
        在 `os.fstat` 入口动手脚（模块打开后的第一次 fstat 就是交出前的核对）。换指方式不能对目标文件本身
        `os.replace` 换名：Windows 上 os.open 的句柄不带 FILE_SHARE_DELETE，对还开着的文件换名是 WinError 5
        （POSIX 语义下才允许换名未关闭文件）——改换父目录符号链接的指向：文件本体与 fd 全程不动，硬链接保证
        换指后路径解析出的 inode 仍与打开时一致，拒绝只能来自真实路径核对这一道。全语义验证在 CI windows runner。"""
        if not (self.fx.caps["symlink"] and self.fx.caps["hardlink"]):
            self.skipTest("此平台不支持符号链接或硬链接（fx.caps.symlink / fx.caps.hardlink 为 False）")
        inside_dir = Path(self.root) / "after-inside"
        inside_dir.mkdir()
        original = inside_dir / "after-swap.txt"
        original.write_bytes(b"inside")
        outside_dir = self.base / "after-outside-dir"
        outside_dir.mkdir()
        os.link(str(original), str(outside_dir / "after-swap.txt"))
        link_dir = Path(self.root) / "after-dir"
        os.symlink(str(inside_dir), str(link_dir))
        path = str(link_dir / "after-swap.txt")
        real_fstat = os.fstat
        swaps = []

        def swapping_fstat(fd):
            if not swaps:
                swaps.append(fd)
                os.unlink(str(link_dir))
                os.symlink(str(outside_dir), str(link_dir))
            return real_fstat(fd)

        with mock.patch.object(os, "fstat", swapping_fstat), mock.patch.object(os, "close", wraps=os.close) as closes:
            assert_error(self, lambda: AQ.open_regular_file(path, root=self.root), "denied", "outside_root")
        self.assertEqual(len(swaps), 1, "窗口确实走到了打开后的核对")
        self.assertEqual(closes.call_count, 1, "被拒绝的 fd 必须被关闭且只关一次")

    def test_open_rejects_a_path_outside_the_root_at_check_time_even_if_it_moves_back(self):
        """打开前的真实路径核对是独立的一道：检查时路径解析到根外就拒，哪怕打开那一刻目录又指回根内、打开到的
        正是检查时看到的同一个 inode（根内文件在根外有一个硬链接，父目录是符号链接）。拒绝发生在打开之前。"""
        if not (self.fx.caps["symlink"] and self.fx.caps["hardlink"]):
            self.skipTest("此平台不支持符号链接或硬链接（fx.caps.symlink / fx.caps.hardlink 为 False）")
        inside = Path(self.root) / "sess-inside"
        inside.mkdir()
        original = inside / "f.bin"
        original.write_bytes(b"same inode")
        outside_dir = self.base / "outside-dir"
        outside_dir.mkdir()
        os.link(str(original), str(outside_dir / "g.bin"))
        link_dir = Path(self.root) / "sess-link"
        os.symlink(str(outside_dir), str(link_dir))
        path = str(link_dir / "g.bin")
        attempts, opened, patcher = self.swap_at_open(
            path, lambda: (os.unlink(str(link_dir)), os.symlink("sess-inside", str(link_dir))))
        with patcher, mock.patch.object(os, "close", wraps=os.close) as closes:
            assert_error(self, lambda: AQ.open_regular_file(path, root=self.root), "denied", "outside_root")
        self.assertEqual(attempts, [], "检查时就在根外：不该走到打开这一步")
        self.assertEqual(opened, [])
        self.assertEqual(closes.call_count, 0)
        self.assertEqual(link_target_for_compare(os.readlink(str(link_dir))),
                         link_target_for_compare(str(outside_dir)), "符号链接没被动过")

    def test_link_target_compare_norms_windows_extended_prefix(self):
        """Windows 形态等价验证（mac 可跑的形状级）：os.readlink 对绝对目标返回的 `\\?\\` / `\\?\\UNC\\` 扩展
        前缀形态，剥前缀后必须与创建时的普通盘符路径 / `\\\\server\\share` 判等。全语义验证在 CI windows runner。"""
        self.assertEqual(link_target_for_compare("\\\\?\\D:\\a\\_temp\\x\\outside-dir", nt=True),
                         link_target_for_compare("D:\\a\\_temp\\x\\outside-dir", nt=True))
        self.assertEqual(link_target_for_compare("\\\\?\\UNC\\server\\share\\outside", nt=True),
                         link_target_for_compare("\\\\server\\share\\outside", nt=True))
        # POSIX 侧不做前缀剥离（行为保持原样），不同形态不判等
        self.assertNotEqual(link_target_for_compare("\\\\?\\D:\\x", nt=False),
                            link_target_for_compare("D:\\x", nt=False))

    def test_open_rejects_real_path_outside_root(self):
        """会话目录本身是指向根外的符号链接：解析后的真实路径必须仍在根内（denied/outside_root）；
        不带 root 参数时同一文件照常打开——核查是 root 范围的，差分对照证明拒绝确实来自根检查。"""
        outside = self.base / "outside-store" / "sess_x"
        outside.mkdir(parents=True)
        target = outside / "artifact.txt"
        target.write_bytes(self.container_bytes(b"BB" * 10))
        store_root = self.base / "store"
        store_root.mkdir()
        link_dir = store_root / "sess_x"
        try:
            os.symlink(str(outside), str(link_dir))
        except (OSError, NotImplementedError, AttributeError):
            self.skipTest("此平台不允许创建符号链接（无特权 Windows 常见）")
        path = str(link_dir / "artifact.txt")
        assert_error(self, lambda: AQ.open_regular_file(path, root=str(store_root)),
                     "denied", "outside_root")
        fd, _after = AQ.open_regular_file(path)
        os.close(fd)

    # —— decode_container ——

    def test_decode_container_ok(self):
        path = self.artifact_entry("paste-a")
        payload = FIXTURE.tiny_png(8, 6)
        result = AQ.decode_container(path, 1024 * 1024, root=self.root)
        self.assertEqual(result["state"], "ok")
        self.assertIsNone(result["reason"])
        self.assertEqual(result["mime"], "image/png")
        self.assertEqual(result["data"], payload)
        self.assertEqual(result["sizeBytes"], len(payload))

    def test_decode_mime_parameters_are_stripped(self):
        path = self.write_bytes("params.txt", self.container_bytes(b"ok", mime=b"image/png;charset=utf-8"))
        result = AQ.decode_container(path, 1024)
        self.assertEqual(result["state"], "ok")
        self.assertEqual(result["mime"], "image/png")

    def test_decode_rejects_symlink_directory_and_missing(self):
        target = self.write_bytes("dec-target.txt", self.container_bytes(b"ok"))
        link = str(self.base / "dec-link.txt")
        have_symlink = True
        try:
            os.symlink(target, link)
        except (OSError, NotImplementedError, AttributeError):
            have_symlink = False
        expectations = ((str(self.base), "unsupported", "not_regular_file"),
                        (str(self.base / "missing.bin"), "unavailable", "io_error"))
        if have_symlink:
            expectations += ((link, "unsupported", "not_regular_file"),)
        for path, code, reason in expectations:
            with self.subTest(path=os.path.basename(path)):
                result = AQ.decode_container(path, 1024)
                self.assertEqual(result["state"], code)
                self.assertEqual(result["reason"], reason)
                self.assertEqual(result["data"], b"")
        if not have_symlink:
            self.skipTest("此平台不允许创建符号链接，符号链接负例缺席")

    def test_decode_size_gate_skips_content_parse(self):
        """超预算的容器根本不读内容：同样不是 data-URL 的垃圾字节，超限回 too_large、
            限内回 invalid_data_url——如果实现先看内容，两个结果会一样。"""
        max_bytes = 10
        limit = AQ.DATA_URL_HEADER_MAX + 4 * ((max_bytes + 2) // 3) + 4
        over = AQ.decode_container(self.write_bytes("g-over.bin", b"z" * (limit + 1)), max_bytes)
        self.assertEqual(over["state"], "too_large")
        self.assertEqual(over["reason"], "too_large")
        within = AQ.decode_container(self.write_bytes("g-within.bin", b"z" * limit), max_bytes)
        self.assertEqual(within["state"], "unsupported")
        self.assertEqual(within["reason"], "invalid_data_url")

    def test_oversized_container_is_rejected_without_being_opened(self):
        """超预算的容器在 lstat 之后即拒：连打开都不打开（上一条只看得到结局，分不出「先看大小」与「先读再说」）。"""
        max_bytes = 10
        limit = AQ.DATA_URL_HEADER_MAX + 4 * ((max_bytes + 2) // 3) + 4
        over = self.write_bytes("g-over2.bin", b"z" * (limit + 1))
        with mock.patch.object(os, "open", wraps=os.open) as opened:
            self.assertEqual(AQ.decode_container(over, max_bytes)["state"], "too_large")
        self.assertEqual(opened.call_count, 0, "超预算的容器不该被打开")
        within = self.write_bytes("g-within2.bin", b"z" * limit)
        with mock.patch.object(os, "open", wraps=os.open) as opened:
            self.assertEqual(AQ.decode_container(within, max_bytes)["reason"], "invalid_data_url")
        self.assertEqual(opened.call_count, 1, "差分对照：限内的容器确实会被打开一次")

    def test_container_that_grew_after_lstat_is_rejected_without_being_read(self):
        """lstat 时还在限额内、打开时已经超了（宿主还在往里写）：打开后的 fstat 再判一次预算，超了不读、回 too_large。"""
        max_bytes = 10
        limit = AQ.DATA_URL_HEADER_MAX + 4 * ((max_bytes + 2) // 3) + 4
        path = self.write_bytes("g-growing.bin", b"z" * (limit - 1))
        real_open = os.open

        def growing_open(file, flags, *rest):
            fd = real_open(file, flags, *rest)
            if os.fspath(file) == path:
                with open(path, "ab") as handle:            # 同一个 inode，长度越过限额
                    handle.write(b"zz")
            return fd

        with mock.patch.object(os, "open", growing_open), mock.patch.object(os, "read", wraps=os.read) as reads:
            result = AQ.decode_container(path, max_bytes)
        self.assertEqual((result["state"], result["reason"], result["data"]), ("too_large", "too_large", b""))
        self.assertEqual(reads.call_count, 0, "超预算之后不该再读容器内容")

    def test_decode_header_window_is_bounded_on_the_full_read_path(self):
        """整体读取这条路的头部窗口也是 512 字节：首个逗号落在窗口之外即 invalid_data_url，容器再小也不放开
            （头部塞满 600 个字符的 mime 段，逗号在下标 612）。"""
        head = b"data:" + b"a" * 600 + b";base64,"
        self.assertGreater(head.index(b","), AQ.DATA_URL_HEADER_MAX)
        result = AQ.decode_container(self.write_bytes("wide-head.bin", head + base64.b64encode(b"y" * 100)), 1024)
        self.assertEqual(result["state"], "unsupported")
        self.assertEqual(result["reason"], "invalid_data_url")

    def test_bounded_prefix_rejects_a_payload_length_that_is_not_a_multiple_of_four(self):
        """超预算容器的有界读取：正文长度不是 4 的倍数即 invalid_data_url——不能靠「只解前缀」把畸形正文洗成合法资源。"""
        payload = base64.b64encode(b"y" * 399)                    # 532 个字符、没有填充
        self.assertEqual(len(payload) % 4, 0)
        for name, body in (("odd-plus.bin", payload + b"A"), ("odd-minus.bin", payload[:-1])):
            with self.subTest(name=name):
                path = self.write_bytes(name, b"data:image/png;base64," + body)
                result = AQ.decode_container(path, 10, truncate=True)
                self.assertEqual((result["state"], result["reason"]), ("unsupported", "invalid_data_url"))
                self.assertEqual(result["data"], b"")

    def test_bounded_prefix_rejects_padding_that_is_not_at_the_very_end(self):
        """有界读取只看得到正文末尾两个字节：合法形态只有 `AA`（无填充）、`A=`、`==`；
            `=` 后面还跟着数据字符（`=A`）即 invalid_data_url。"""
        payload = base64.b64encode(b"y" * 399)
        for number, (tail, state) in enumerate(((b"=A", "unsupported"), (b"A=", "ok"), (b"==", "ok"), (b"AA", "ok"))):
            with self.subTest(tail=tail):
                path = self.write_bytes("tail-%d.bin" % number, b"data:image/png;base64," + payload[:-2] + tail)
                result = AQ.decode_container(path, 10, truncate=True)
                self.assertEqual(result["state"], state, result)
                self.assertEqual(result["reason"], None if state == "ok" else "invalid_data_url")
                if state == "ok":
                    self.assertTrue(result["truncated"])
                    self.assertEqual(result["sizeBytes"], 399 - (2 if tail == b"==" else 1 if tail == b"A=" else 0))

    def test_bounded_prefix_rejects_a_total_smaller_than_the_prefix(self):
        """按容器长度换算出的完整字节数小于已经解出的前缀：容器长度与内容对不上，invalid_data_url
            （不让 `sizeBytes` 报一个比实际给出的字节还小的数）。换算函数替身返回一个过小的数来造这个不一致。"""
        payload = base64.b64encode(b"y" * 399)
        path = self.write_bytes("short-total.bin", b"data:image/png;base64," + payload)
        with mock.patch.object(AQ, "_decoded_length", lambda length, tail: 3):
            result = AQ.decode_container(path, 10, truncate=True)
        self.assertEqual((result["state"], result["reason"]), ("unsupported", "invalid_data_url"))
        self.assertEqual(result["data"], b"")

    def test_bounded_prefix_rejects_misplaced_padding_before_the_tail(self):
        """末尾 4 个字符一并看：`…x=A==` 的填充位置不对，整段严格解码会拒，有界读取同样拒——两条路的结论要一致。"""
        payload = base64.b64encode(b"y" * 399)
        for name, body in (("mid-pad.bin", payload[:-4] + b"=A=="), ("mid-pad3.bin", payload[:-3] + b"=A=")):
            with self.subTest(name=name):
                path = self.write_bytes(name, b"data:image/png;base64," + body)
                bounded = AQ.decode_container(path, 10, truncate=True)
                self.assertEqual((bounded["state"], bounded["reason"]), ("unsupported", "invalid_data_url"))
                self.assertEqual(AQ.decode_container(path, 10 ** 6)["state"], "unsupported")     # 整段读取同拒
        honest = self.write_bytes("honest-pad.bin", b"data:image/png;base64," + payload[:-4] + b"xA==")
        self.assertEqual(AQ.decode_container(honest, 10, truncate=True)["sizeBytes"], 397)      # 合法的两位填充照常

    def test_inline_bounded_prefix_rejects_misplaced_padding_too(self):
        """inline 的有界解码同款：填充不在最末尾 → invalid_data_url；合法填充照常给出完整字节数。"""
        head = "data:image/png;base64,"
        payload = base64.b64encode(b"z" * 399).decode("ascii")
        self.assertEqual(AQ._decode_inline_prefix(head + payload[:-4] + "=A==", 10),
                         (None, None, "invalid_data_url"))
        data, total, reason = AQ._decode_inline_prefix(head + payload[:-4] + "xA==", 10)
        self.assertEqual((reason, total, len(data)), (None, 397, 12))

    def test_decode_rejects_non_data_url_payload(self):
        result = AQ.decode_container(self.write_bytes("plain.txt", b"hello world"), 1024)
        self.assertEqual(result["state"], "unsupported")
        self.assertEqual(result["reason"], "invalid_data_url")

    def test_decode_rejects_invalid_base64(self):
        """严格 base64：长度不是 4 的倍数、非法字符、填充在中间、填充超过两个。"""
        for name, body in (("len.txt", b"data:image/png;base64,AAAAA"),
                           ("chars.txt", b"data:image/png;base64,A@@A"),
                           ("pad-mid.txt", b"data:image/png;base64,AA==AA=="),
                           ("pad-many.txt", b"data:image/png;base64,A==="),
                           ("space.txt", b"data:image/png;base64,AAAA AAAA")):
            with self.subTest(name=name):
                result = AQ.decode_container(self.write_bytes(name, body), 1024)
                self.assertEqual(result["state"], "unsupported")
                self.assertEqual(result["reason"], "invalid_data_url")
                self.assertEqual(result["data"], b"")

    def test_decode_header_must_fit_512_bytes(self):
        """头部上限 512 字节：逗号落在 `raw[:512]` 窗口内才解析；超过即 invalid_data_url，与正文无关。
        mime 段加长把逗号推到窗口边界：下标 511（第 512 字节）恰好可见，越过窗口就拒绝。"""
        exact = b"data:" + b"a" * 499 + b";base64,"                      # 逗号在下标 511
        result = AQ.decode_container(self.write_bytes("fit.txt", exact + base64.b64encode(b"z" * 100)), 1024)
        self.assertEqual(result["state"], "ok", result)
        self.assertIsNone(result["mime"])                                 # 超长 mime 段归一后按缺失处理
        self.assertEqual(result["sizeBytes"], 100)
        beyond = b"data:image/png;base64," + b"A" * 600 + b"," + base64.b64encode(b"y" * 100)
        result = AQ.decode_container(self.write_bytes("beyond.txt", beyond), 1024)
        self.assertEqual(result["state"], "unsupported")
        self.assertEqual(result["reason"], "invalid_data_url")

    def test_decode_decoded_size_over_budget(self):
        """容器文件在限额内、解码后超预算：too_large，不返回部分字节。"""
        path = self.write_bytes("over.txt", self.container_bytes(b"A" * 100))
        result = AQ.decode_container(path, 10)
        self.assertEqual(result["state"], "too_large")
        self.assertEqual(result["reason"], "too_large")
        self.assertEqual(result["data"], b"")
        self.assertEqual(result["sizeBytes"], 0)

    def test_decode_denies_real_path_outside_root(self):
        outside = self.base / "outside-dec" / "sess_y"
        outside.mkdir(parents=True)
        (outside / "artifact.txt").write_bytes(self.container_bytes(b"CC" * 10))
        store_root = self.base / "store-dec"
        store_root.mkdir()
        link_dir = store_root / "sess_y"
        try:
            os.symlink(str(outside), str(link_dir))
        except (OSError, NotImplementedError, AttributeError):
            self.skipTest("此平台不允许创建符号链接（无特权 Windows 常见）")
        result = AQ.decode_container(str(link_dir / "artifact.txt"), 1024, root=str(store_root))
        self.assertEqual(result["state"], "denied")
        self.assertEqual(result["reason"], "outside_root")


if __name__ == "__main__":
    unittest.main()
